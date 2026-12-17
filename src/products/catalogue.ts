/**
 * Which media an order gets, decided from ShopDeck's product name.
 *
 * ShopDeck gives us one free-text field per order - `products` - and nothing
 * resembling a SKU. So matching is by name, and the rule is: an order gets
 * media only when we are certain which product it is. A wrong video is worse
 * than no video, because it goes to a customer who already paid attention.
 *
 * Every title below was taken from the 35 live orders in the database, not
 * invented. The counts in each comment are what that title had on 17 Dec 2026,
 * kept as a hint about which rules actually carry traffic.
 *
 * To add a product: drop its files in media/products/<key>/, add a BUNDLE
 * entry, and add its titles to MATCHERS. Nothing else changes.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const MEDIA_ROOT = join(process.cwd(), 'media', 'products');

export type ProductKey =
  | 'sound_gun'
  | 'classic_sound_set'
  | 'air_pistol'
  | 'air_rifle'
  | 'decorative_rifle';

export interface MediaItem {
  /** Path relative to the product's own folder. */
  file: string;
  kind: 'video' | 'image';
}

export interface Bundle {
  key: ProductKey;
  /** For logs and the dashboard, not for the customer. */
  label: string;
  /** Sent in this order; the caption rides on the first item only. */
  media: MediaItem[];
}

const BUNDLES: Record<ProductKey, Bundle> = {
  sound_gun: {
    key: 'sound_gun',
    label: 'Metal Sound Cork Gun',
    media: [
      { file: '01_live_video.mp4', kind: 'video' },
      { file: '02_bullets.jpg', kind: 'image' },
      { file: '03_black_colour.jpg', kind: 'image' },
      { file: '04_set_of_4.mp4', kind: 'video' },
    ],
  },
  /**
   * The shop's best seller - 21 of the 35 live orders - and NOT the Spartan.
   *
   * It is a separate ShopDeck listing at a separate price: every one of those
   * 21 orders was billed Rs 2,499, against the Spartan's Rs 1,999. The videos
   * are the right videos (it is the same kind of metal cork pistol), but the
   * Spartan's caption is the wrong caption: it would quote a customer Rs 500
   * less than they have just paid, and link them to a listing they did not buy.
   *
   * So it ships with media and no caption.txt, which marks it not-ready: the
   * sender refuses it by name until someone writes the real price and link.
   * Four files short of a feature beats 21 customers quoted the wrong price.
   */
  classic_sound_set: {
    key: 'classic_sound_set',
    label: 'Classic Metal Sound Cork Toy Pistol Set',
    media: [
      { file: '01_live_video.mp4', kind: 'video' },
      { file: '02_bullets.jpg', kind: 'image' },
      { file: '04_set_of_4.mp4', kind: 'video' },
    ],
  },
  air_pistol: {
    key: 'air_pistol',
    label: 'Balloon Bursting Metal Air Pistol',
    media: [
      { file: '01_live_video.mp4', kind: 'video' },
      { file: '02_100_pellets_free.jpg', kind: 'image' },
    ],
  },
  air_rifle: {
    key: 'air_rifle',
    label: 'Air Gun Rifle 3 ft',
    media: [
      { file: '01_live_video.mp4', kind: 'video' },
      { file: '02_range_test.mp4', kind: 'video' },
      { file: '03_rifle_3ft.jpg', kind: 'image' },
      { file: '04_300_pellets_free.jpg', kind: 'image' },
    ],
  },
  decorative_rifle: {
    key: 'decorative_rifle',
    label: 'Decorative Showpiece Rifle',
    media: [{ file: '01_rifle_4ft_video.mp4', kind: 'video' }],
  },
};

/**
 * Name fragments that identify a product, lowercased.
 *
 * Checked in array order, so put the specific before the general: "wooden and
 * metal rifle" must beat the bare "metal" that the pistols also carry.
 */
const MATCHERS: Array<{ key: ProductKey; patterns: RegExp[] }> = [
  {
    // 1 order: "Balloon Bursting Wooden and Metal Rifle 3 ft"
    key: 'air_rifle',
    patterns: [/wooden and metal rifle/, /air\s*gun rifle/, /airgun rifle/],
  },
  {
    // 5 orders: "Balloon Bursting Metal Air Pistol  "
    key: 'air_pistol',
    patterns: [/balloon bursting metal air pistol/, /metal air pistol/],
  },
  {
    // 21 orders: "Classic Metal Sound Cork Toy Pistol Set " - Rs 2,499.
    // Must be tested before sound_gun: it also contains "sound cork".
    key: 'classic_sound_set',
    patterns: [/classic metal sound cork/, /sound cork toy pistol set/],
  },
  {
    // 5 orders: "Spartan Sound Cork Gun - Action-Packed Play Toy ..." - Rs 1,999
    key: 'sound_gun',
    patterns: [/spartan/, /sound cork gun/, /cork gun/],
  },
  {
    // 0 orders so far - product 4 has not sold yet. The rule is here so the
    // first one that lands is handled without a code change.
    key: 'decorative_rifle',
    patterns: [/decorative/, /showpiece/],
  },
];

/**
 * Titles we deliberately refuse to match, with the reason.
 *
 * The cork pellets are a refill, not one of the four products. They are the
 * trap this list exists for: "Cork Pellets for Toy Pistols" contains "cork"
 * and "pistol", so a looser matcher would happily send someone a four-minute
 * video of a gun they already own. Checked before MATCHERS.
 */
const EXCLUDED: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /cork pellets/, reason: 'refill pack, not one of the four products' },
  { pattern: /pellets.*pack of/, reason: 'refill pack, not one of the four products' },
];

export type MatchResult =
  | { matched: true; bundle: Bundle; title: string }
  | { matched: false; title: string; reason: string };

/** Normalises ShopDeck's title: trailing spaces, double spaces, en/em dashes. */
function normalise(title: string): string {
  return title
    .toLowerCase()
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Reads the `products` field off a raw ShopDeck payload.
 *
 * It is a string today. It is modelled as possibly-an-array because a
 * two-line order is the obvious next shape, and discovering that in
 * production is worse than handling it now.
 */
export function productTitles(raw: unknown): string[] {
  if (raw === null || typeof raw !== 'object') return [];
  const value = (raw as Record<string, unknown>).products;
  if (typeof value === 'string') return value.trim() === '' ? [] : [value];
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item : (item as Record<string, unknown>)?.name))
      .filter((item): item is string => typeof item === 'string' && item.trim() !== '');
  }
  return [];
}

/** Decides the bundle for one product title. */
export function matchTitle(title: string): MatchResult {
  const text = normalise(title);

  for (const { pattern, reason } of EXCLUDED) {
    if (pattern.test(text)) return { matched: false, title, reason };
  }
  for (const { key, patterns } of MATCHERS) {
    if (patterns.some((pattern) => pattern.test(text))) {
      return { matched: true, bundle: BUNDLES[key], title };
    }
  }
  return { matched: false, title, reason: 'no rule matches this title' };
}

/**
 * Every bundle an order earns, de-duplicated.
 *
 * An order for two products gets both bundles. An order whose titles all miss
 * returns an empty array, and the caller sends nothing.
 */
export function bundlesForOrder(raw: unknown): { bundles: Bundle[]; skipped: MatchResult[] } {
  const bundles: Bundle[] = [];
  const skipped: MatchResult[] = [];
  const seen = new Set<ProductKey>();

  for (const title of productTitles(raw)) {
    const result = matchTitle(title);
    if (!result.matched) {
      skipped.push(result);
      continue;
    }
    if (seen.has(result.bundle.key)) continue;
    seen.add(result.bundle.key);
    bundles.push(result.bundle);
  }
  return { bundles, skipped };
}

/** Absolute path to one media file. */
export function mediaPath(bundle: Bundle, item: MediaItem): string {
  return join(MEDIA_ROOT, bundle.key, item.file);
}

/** The Hindi caption that rides on the bundle's first message. */
export function caption(bundle: Bundle): string {
  const text = readFileSync(join(MEDIA_ROOT, bundle.key, 'caption.txt'), 'utf8').trim();
  if (text === '') throw new Error(`caption.txt for ${bundle.key} is empty`);
  return text;
}

/**
 * Is this bundle safe to send?
 *
 * A bundle with no caption.txt is a product whose name, price or link nobody
 * has confirmed yet. It is held back rather than sent with another product's
 * words - see classic_sound_set for the case this exists for.
 */
export function readiness(bundle: Bundle): { ready: true } | { ready: false; reason: string } {
  try {
    caption(bundle);
  } catch {
    return {
      ready: false,
      reason: `no caption yet - write media/products/${bundle.key}/caption.txt (name, price, link)`,
    };
  }
  for (const item of bundle.media) {
    if (!existsSync(mediaPath(bundle, item))) {
      return { ready: false, reason: `missing media file ${item.file}` };
    }
  }
  return { ready: true };
}

export { BUNDLES };
