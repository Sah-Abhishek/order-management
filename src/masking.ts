/**
 * PII masking for anything written to disk.
 *
 * Discovery saves real responses from a live seller account, so every sample
 * passes through maskDeep() before it is written. Masking is deliberately
 * shape-preserving: a masked phone is still recognisably a phone, so the
 * report stays useful for designing a database schema, while the actual
 * customer data never lands in the repo.
 *
 * Two passes run over every value:
 *   1. by key name  - "customer_phone", "address_line1", "email", ...
 *   2. by value     - an email address or a +91 number found inside any string
 */

export type PiiCategory = 'phone' | 'email' | 'address' | 'pincode' | 'name' | 'identifier';

export interface MaskedPath {
  /** JSON-path-ish location, e.g. `$.orders[0].customer_phone`. */
  path: string;
  category: PiiCategory;
  /** Why it was masked: the key matched, or the value looked like PII. */
  reason: 'key' | 'value';
}

export interface MaskResult<T> {
  value: T;
  maskedPaths: MaskedPath[];
}

export const MASK_NOTICE =
  'Customer PII in this file is masked by src/masking.ts. Phone numbers keep ' +
  'their last 4 digits, emails keep their domain, pincodes keep the first 3 ' +
  'digits, names keep initials, and street addresses are replaced entirely.';

/** Checked in order; the first match wins. */
const KEY_RULES: ReadonlyArray<{ category: PiiCategory; test: RegExp }> = [
  {
    category: 'phone',
    test: /(phone|mobile|msisdn|whatsapp|^tel$|telephone|contact_?(no|num|number)|alt(ernate)?_?(no|num|number))/i,
  },
  { category: 'email', test: /e[-_]?mail/i },
  { category: 'pincode', test: /(pin_?code|postal_?code|postcode|^zip)/i },
  {
    category: 'address',
    test: /(address|addr|street|locality|landmark|line_?[12]$|^line[12]$|flat|building|house_?(no|number)|colony|sector|apartment)/i,
  },
  {
    category: 'name',
    test: /((customer|buyer|recipient|consignee|contact|billing|shipping|receiver|user|seller)_?(full_?)?name|^(first|last|middle|full)_?name$)/i,
  },
  {
    category: 'identifier',
    test: /(gstin|^pan$|_pan$|aadha?ar|^upi|vpa|account_?(no|number)|ifsc|card_?(no|number)|cvv)/i,
  },
];

/** Exported so the report can explain which field names trigger masking. */
export function classifyKey(key: string): PiiCategory | undefined {
  for (const rule of KEY_RULES) {
    if (rule.test.test(key)) return rule.category;
  }
  return undefined;
}

const EMAIL_IN_VALUE = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
/** Only explicitly country-coded numbers, so numeric order ids are left alone. */
const INTL_PHONE_IN_VALUE = /(?:\+91|0091)[\s-]?\d{10}/g;

export function maskPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 4) return 'XXXX';
  const keep = digits.slice(-4);
  const hidden = 'X'.repeat(Math.max(digits.length - 4, 2));
  return `${raw.trimStart().startsWith('+') ? '+' : ''}${hidden}${keep}`;
}

export function maskEmail(raw: string): string {
  const at = raw.lastIndexOf('@');
  if (at <= 0) return '***';
  const local = raw.slice(0, at);
  const domain = raw.slice(at + 1);
  return `${local[0] ?? '*'}***@${domain}`;
}

export function maskName(raw: string): string {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '***';
  return parts.map((part) => `${part[0]?.toUpperCase() ?? '*'}***`).join(' ');
}

export function maskPincode(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 3) return 'XXXXXX';
  return `${digits.slice(0, 3)}${'X'.repeat(Math.max(digits.length - 3, 3))}`;
}

export function maskString(value: string, category: PiiCategory): string {
  switch (category) {
    case 'phone':
      return maskPhone(value);
    case 'email':
      return maskEmail(value);
    case 'name':
      return maskName(value);
    case 'pincode':
      return maskPincode(value);
    case 'address':
      return `[masked address · ${value.length} chars]`;
    case 'identifier':
      return `[masked · ${value.length} chars]`;
  }
}

/**
 * MCP servers routinely return a whole JSON document inside a text block, so a
 * string can hold an entire order. Parse those and mask them structurally -
 * without this, key-based masking never sees the fields inside.
 */
function tryParseJsonContainer(value: string): unknown {
  const trimmed = value.trim();
  if (trimmed.length < 2) return undefined;
  const first = trimmed[0];
  if (first !== '{' && first !== '[') return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed !== null && typeof parsed === 'object' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Masks PII found inside a string that no key rule covered. */
function maskWithinValue(value: string): { value: string; hit: PiiCategory | undefined } {
  let hit: PiiCategory | undefined;
  let out = value.replace(EMAIL_IN_VALUE, (match) => {
    hit = 'email';
    return maskEmail(match);
  });
  out = out.replace(INTL_PHONE_IN_VALUE, (match) => {
    hit ??= 'phone';
    return maskPhone(match);
  });
  return { value: out, hit };
}

/**
 * Deep-clones `input`, masking every value that looks like customer PII.
 * Non-PII values (order ids, amounts, statuses, city, state, product names)
 * are passed through untouched.
 */
export function maskDeep<T>(input: T, basePath = '$'): MaskResult<T> {
  const maskedPaths: MaskedPath[] = [];

  const walk = (node: unknown, path: string, inheritedCategory?: PiiCategory): unknown => {
    if (node === null || node === undefined) return node;

    if (Array.isArray(node)) {
      return node.map((item, index) => walk(item, `${path}[${index}]`, inheritedCategory));
    }

    if (typeof node === 'object') {
      if (node instanceof Date) return node.toISOString();
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        // A nested object inherits its parent's category, so everything under
        // an "address" key is masked too - except city / state / country,
        // which are useful for the dashboard and are not identifying.
        const category = classifyKey(key) ?? inheritedCategory;
        out[key] = walk(value, `${path}.${key}`, category);
      }
      return out;
    }

    if (typeof node === 'string') {
      if (inheritedCategory) {
        if (/^(city|state|country|district|region)$/i.test(path.split('.').pop() ?? '')) {
          return node;
        }
        maskedPaths.push({ path, category: inheritedCategory, reason: 'key' });
        return maskString(node, inheritedCategory);
      }
      // A JSON document carried inside a text block: mask it as structure, then
      // put it back as a string, so the saved "raw" response stays faithful.
      const embedded = tryParseJsonContainer(node);
      if (embedded !== undefined) {
        return JSON.stringify(walk(embedded, `${path}<json>`), null, 2);
      }
      const scanned = maskWithinValue(node);
      if (scanned.hit) {
        maskedPaths.push({ path, category: scanned.hit, reason: 'value' });
        return scanned.value;
      }
      return node;
    }

    if (typeof node === 'number' && inheritedCategory) {
      maskedPaths.push({ path, category: inheritedCategory, reason: 'key' });
      return maskString(String(node), inheritedCategory);
    }

    return node;
  };

  return { value: walk(input, basePath) as T, maskedPaths };
}
