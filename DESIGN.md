# Design spec — ShopDeck order confirmation

Everything needed to rebuild this interface in Figma, or to extend it in code
without it drifting. Values are the ones actually in `app/globals.css`; if the
two disagree, the stylesheet is right and this file is stale.

Produced by an [unslop](https://github.com/heydamir/unslop) pass
(Damir Sokolovsky, CC BY 4.0).

---

## 1. Direction

Five lines that decide every value below. Change these and the rest has to move.

| | |
| --- | --- |
| **Product** | One Indian D2C seller ringing COD customers to confirm orders before they ship |
| **Character** | Quick, plain-spoken, a little warm |
| **World** | The packing table behind a small shop — order slips, kraft tape, courier labels, a phone held to the ear. Paper and ink, not screens |
| **Moments** | The day's call queue as one wide chart; the call-attempt strip on every order row |
| **Signature** | The attempt tally — filled ticks counting how many times this customer has been rung. Used nowhere else |

**Template check:** swap the product name for another and the screen should
stop making sense. The warm paper ramp, the ember accent, the hour chart and
the tally are what make it this product's screen and not a generic admin panel.

---

## 2. Colour

One warm neutral ramp. Surfaces never carry the accent: a seller looks at this
for hours, so the content has to hold the colour.

### Neutrals

| Role | Hex | Used for |
| --- | --- | --- |
| Page background | `#f7f4ee` | The sheet everything sits on |
| Surface | `#fdfbf7` | Cards, panels, table, inputs |
| Raised | `#efe9df` | Table header, row hover, chart's settled bars, `pre` |
| Hairline | `rgba(31,27,22,0.09)` | Every border between surfaces |
| Hairline strong | `rgba(31,27,22,0.16)` | Control borders, where a hairline would vanish |
| Primary text | `#1f1b16` | Headings, figures, table values |
| Secondary text | `#5e554a` | Body inside banners |
| Muted text | `#7b7266` | Labels, meta, captions, axis |

Muted on surface measures **4.58:1** — it is for meta only, never body copy.

### Accent

| | Hex | Contrast |
| --- | --- | --- |
| Accent | `#b4530a` | **5.02:1** with white text |
| Accent ink | `#ffffff` | Text on accent |
| Accent soft | `#f6e8d9` | Reserved; not currently used on a surface |

The accent appears in exactly four places: the primary button, the "Still to
call" figure, the pending bars in the chart, and the busiest city's bar. That is
roughly 2% of the screen. **Adding a fifth use needs a reason** — the figure
loses its urgency the moment the colour is decoration.

### Semantic

Colour that only ever carries meaning, never decoration.

| Role | Text | Background |
| --- | --- | --- |
| Positive — confirmed, delivered, prepaid | `#16a34a` | `#e7f3ea` |
| Negative — cancelled, RTO, failed sync | `#c02626` | `#f8e8e6` |
| Notice — pending, created, COD | `#9a5b00` | `#f8edda` |
| Neutral — unknown, absent | `#5e554a` | `#efe9df` |

**Light only.** `color-scheme: light` is set so the OS theme cannot drag form
controls, scrollbars or the caret dark. There is no dark variant, on purpose:
one theme means one set of contrast decisions to get right.

---

## 3. Type

| | Family | Weights |
| --- | --- | --- |
| Interface | **DM Sans** | 400, 500 |
| Figures and meta | **IBM Plex Mono** | 400, 500 |

Loaded with `next/font/google` as `--font-sans` and `--font-mono`.

| Use | Size | Line height | Weight | Tracking |
| --- | --- | --- | --- | --- |
| Page title | 32 | 1.15 | 500 | 0 |
| Panel heading | 17 | 1.5 | 500 | 0 |
| Stat figure | 36 | 1 | 500 | 0, tabular |
| Body, table cell | 16 / 15 | 1.5 | 400 | 0 |
| Card label, panel note | 14 | 20 | 400 | 0 |
| Table header, field label, meta | 13 | 18 | 400 | 0 |
| Chart axis | 12 | — | 400 mono | 0 |

**Rules.** Sentence case everywhere — no uppercase tracked labels. Hierarchy
comes from size and colour, never weight. No weight above 500. No italic. No
negative tracking: nothing here is large enough to earn it. Every figure uses
`tabular-nums` so columns line up.

---

## 4. Spacing and layout

Scale: **4, 8, 12, 16, 20, 24, 32, 40, 48, 64**. Every margin, padding, gap and
fixed height is one of these. No `13px` nudges.

| | Value |
| --- | --- |
| Page padding | 32 |
| Content max width | 1600 |
| Header min height | 64, 24 below before its rule |
| Card padding | 20 |
| Panel padding | 24 |
| Grid gap | 16 |
| Table cell padding | 16 × 20 |
| Table header padding | 14 × 20 |
| Control height | 40 |
| Section break | 32 |

### Grid

```
┌───────────────────────────────────────────────────────────┐
│ Header · title left, sync state and Sync now right        │
├───────────────────────────────────────────────────────────┤
│ Connection card (full width, only until connected)        │
├───────────┬───────────┬───────────┬───────────────────────┤
│ Orders    │ Still to  │ Confirmed │ Order value           │  4 stats
│ today     │ call ◄accent          │                       │  min 220
├───────────┴───────────┴───┬───────┴───────────────────────┤
│ When the orders came in   │ Where they are going          │  2fr : 1fr
│ (the main chart)          │ (ranked city list)            │
├───────────────────────────┴───────────────────────────────┤
│ Filters — date, status, payment, confirmation, search     │
├───────────────────────────────────────────────────────────┤
│ Orders table                                              │
└───────────────────────────────────────────────────────────┘
```

Below **900px** the two-column rows stack. The stat grid reflows on its own
(`auto-fit, minmax(220px, 1fr)`).

The grid deliberately has rhythm: four equal compact stats, then an uneven
split. Four more equal cards below would read as a template.

---

## 5. Radius and depth

| Element | Radius |
| --- | --- |
| Badge, tag | 6 |
| Button, input, select, `pre` | 8 |
| Card, table, filter bar | 14 |
| Panel | 16 |

**Nesting:** inner = outer − padding, never below 4. A 14 card with 20 padding
holds 8-radius controls comfortably.

**Depth:** none. No shadows anywhere. Separation comes from the surface step
plus a hairline. Nothing floats, because nothing here is above anything else.

---

## 6. Components

### Stat card
Surface, 20 padding, 14 radius. Label 14 muted → figure 36/500 tabular →
sub 13 muted, 12 above it. Numbers only: no sparkline, no icon, no mini bar.
`card-accent` puts the figure in the accent and is used once, on "Still to call".

### Panel
Surface, 24 padding, 16 radius. Heading 17/500, note 14 muted directly under it,
then the content 24 below.

### Hour chart
Inline SVG, `viewBox="0 0 640 160"`, `preserveAspectRatio="none"`, 200 tall in
CSS. 24 bars, one per hour, 4 apart. The full bar is the raised surface; the
pending share is drawn over it in the accent, both anchored to the baseline.
Hour labels are **HTML positioned under the SVG**, never inside it — stretching
the chart to the panel width would distort type.

### City row
Name 15 left, count 13 mono muted right, then a 4-tall bar spanning both
columns. Bars are muted; the busiest city alone is accent.

### Table
Header: raised surface, 13 muted, 400 weight, hairline under. Rows: 15, 16 × 20
padding, hairline between, raised on hover, last row's border removed. Amount
right-aligned, mono, tabular.

Phone is **its own column**, mono 15, underlined with a hairline, and is a
`tel:` link — it turns accent on hover. It is the thing the screen exists for.

### Badge
4 × 10, radius 6, 13/18. Semantic tone only. ShopDeck's own statuses have their
underscores replaced with spaces before display.

### Attempt tally — the signature
A row of 4 × 16 ticks, 3 apart, radius 2, in the accent; muted at 45% once the
order is settled (confirmed, cancelled or duplicate). Caps at 5 ticks, then
`+n` in mono. Zero attempts shows an em dash. **This mark appears nowhere else.**

### Buttons
40 tall, 20 side padding, radius 8, 15/500.
Primary: accent fill, white text. Secondary: surface with a strong hairline.
Hover changes background only; press is `scale(0.98)`.

### Inputs
40 tall, 12 side padding, radius 8, 15. Border goes from hairline-strong to
muted on hover. Label 13 muted, 4 above the control.

### Focus
`2px solid var(--accent)` with `2px` offset, on every interactive element.

---

## 7. Motion

One curve: `cubic-bezier(0.22, 1, 0.36, 1)`.

| Use | Duration |
| --- | --- |
| Hover, border, press | 140ms |
| Anything larger | 320ms |

Only `color`, `background`, `border-color`, `opacity` and `transform` are
transitioned, and each is named — never `transition: all`. No looping
animation, no pulse, no hover lift, no entrance stagger.

---

## 8. Copy

- Sentence case. No uppercase labels.
- No trailing full stop on a heading, label, button or one-line message.
- No exclamation marks. No greeting headlines.
- Short labels: `Search`, not `Search anything…`.
- Say what a figure compares to: `of 35 orders`, `₹2,488 average`.
- Never tell a seller to run a terminal command. "Press Sync now", not
  `npm run sync`.
- An em dash `—` marks an absent value, not `-` or `N/A`.

---

## 9. Do not

Things removed in the design pass. Putting any of them back undoes it.

- Uppercase tracked labels (`COD VS PREPAID`)
- A seventh stat card, or six equal cards in one row
- Font weights above 500, or `650`
- Negative tracking on anything under 40px
- The accent on a surface, border or background
- Gradients of any kind, glows, coloured shadows, or any shadow at all
- Emoji as icons
- A second chart the same size as the hour chart
- Decoration inside a stat card

---

## 10. Rebuilding this in Figma

1. **Styles first.** Eight neutrals, four accent/semantic pairs, seven text
   styles from §3. Name them by role (`text/muted`), not by value (`brown-400`).
2. **Grid.** 1600 frame, 32 padding, 16 gutters.
3. **Components** in §6 order — badge, button, input, stat card, table row,
   panel — each with its hover and focus variants.
4. **Compose** the page per the §4 diagram.
5. **Check** against §9 before handing it back.

To skip steps 1–4, import the running page with the **html.to.design** plugin:
its browser extension captures `localhost:3000` directly and produces editable
layers from the real screen.

---

## 11. Direction B — the call console

A second, deliberately opposed direction, built in Figma as five screens:
**https://www.figma.com/design/BTh3iqUSuD4vHAKExk941Y**

Direction A (everything above) assumes the seller *browses*. Direction B
assumes the seller *works a queue* — ninety calls to clear before the courier
pickup, one after another. That single assumption changes everything below it.

### What differs, and why

| | A — paper dashboard | B — call console |
|---|---|---|
| Unit of work | the table | one order |
| Surface | warm cream `#f7f4ee` | warm graphite `#f5f3f0` |
| Type | DM Sans + IBM Plex Mono | Geist + Geist Mono |
| Accent | ember `#b4530a` | copper `#9c4221` |
| Largest element | the day's order count | the phone number, 52px |
| Signature | the attempt tally | keycaps on every action |
| Iconography | none | Lucide, 20px |
| Input | mouse | keyboard, mouse optional |

Both are warm and light. A is *paper* — cream, editorial, a printed day sheet.
B is *graphite* — a warm grey instrument panel with a copper accent. The
difference is register, not hue family: one is stationery, one is equipment.

### Why copper, and not orange

Orange was tried first and rejected. The reason is measurable, not taste:

- A vivid orange (`#f97316`) cannot carry white text — 2.8:1. It only works
  with dark ink on it, which reads consumer, not corporate.
- Any orange dark enough for white text lands within a few degrees of
  Direction A's ember, so the two directions stop being distinguishable.
- Orange crowds red. `refused` in red beside an orange accent is a
  near-miss at 13px, which is exactly where it must not be ambiguous.

Copper at `#9c4221` carries white at 6.5:1, sits far enough from ember, and
leaves red free. The warmth then comes from the **neutrals** — every grey is
warm-biased — so the accent only has to be confident, not loud.

### The five screens

| | Screen | What it is for |
|---|---|---|
| 1 | **Call console** | the queue, worked one order at a time |
| 2 | **All orders** | the scan view, for looking something up |
| 3 | **Order detail** | where a call gets recorded |
| 4 | **Connect** | before any credentials exist |
| 5 | **Queue cleared** | the day finished |

Screens 1 and 2 are the two halves of the product, and the top bar carries a
tab for each. Screen 3 is reached from either. Screens 4 and 5 are states, not
destinations — but they are the first and last thing a seller ever sees, so
they are designed, not left to chance.

### Layout — screen 1

```
┌──────────────────────────────────────────────────────────┐
│ top bar 64 · mark · ▤ Queue | ▦ All orders · progress    │
├──────────┬──────────────────────────────┬────────────────┤
│ queue    │ call card                    │ day rail       │
│ 320      │   ref · COD                  │ 280            │
│          │   name, 30                   │                │
│ next ──▸ │   +91 97845 31002, 52   ☎ D  │ six figures    │
│ waiting  │   facts                      │ ───            │
│ ...      │   ✓ Confirm  ✕ Refused  ↺ ⇥  │ ₹ at risk, 28  │
│          │ ──────────────────────────── │ ───            │
│          │ ⌖ address to read back │ ✕   │ sync meta      │
│ J K hint │ just done ×3                 │                │
└──────────┴──────────────────────────────┴────────────────┘
```

### Colour

Fourteen variables in one collection, all bound — nothing hardcoded. **Light is
the default mode; Dark is a second mode on the same collection.** Flipping the
whole product is a mode switch, not a redesign. Contrast is measured against
`bg/card`.

| Token | Light | Dark | Use |
|---|---|---|---|
| `bg/page` | `#f5f3f0` | `#121110` | the middle column |
| `bg/rail` | `#edeae5` | `#0c0b0a` | both rails, top bar |
| `bg/card` | `#ffffff` | `#1a1817` | call card, panels, table |
| `bg/raised` | `#e6e2db` | `#262321` | keycaps, chips, active row |
| `line/hairline` | `#dbd6cd` | `#332f2c` | every 1px edge |
| `text/primary` | `#1c1a17` | `#f2efea` | 18.1:1 |
| `text/secondary` | `#57514a` | `#b3aca4` | 7.8:1 |
| `text/muted` | `#6e6760` | `#8a827a` | 5.6:1 — the floor, still AA on all three surfaces |
| `accent/base` | `#9c4221` | `#c9704a` | dial, confirm, save, next in queue |
| `accent/ink` | `#ffffff` | `#1a0f08` | text on copper — 6.5:1 |
| `accent/text` | `#8a3a1d` | `#e09b76` | copper *as type* — 7.3:1 |
| `signal/positive` | `#1f6b45` | `#5fc48f` | confirmed — 6.5:1 |
| `signal/negative` | `#9f1239` | `#f0718d` | refused — 8.7:1 |
| `signal/waiting` | `#7a3b8f` | `#c08ae0` | call back — 7.4:1 |

Two notes worth keeping:

- **`accent/base` and `accent/text` are separate tokens.** A colour that works
  as a button fill rarely works as 13px type on white. Splitting the role is
  cheaper than discovering the failure at review.
- **`signal/waiting` is violet, not amber.** Amber beside copper is a near-miss.
  Violet means *deferred* and nothing else. COD is not a signal at all — it is
  on 35 of 35 orders, so it is set in neutral text.

### Components

Twenty-seven: nine structural, eighteen icons.

| Component | Notes |
|---|---|
| **Keycap** | hugs its own label, so `C` stays square and `enter` grows. Radius 6, raised fill, hairline edge |
| **Queue row** | name, city, amount, time; state dot overridden per instance |
| **Stat line** | label left, figure right. Fills the day rail |
| **Tab** | swappable icon slot + label. Active state overrides fill and weight |
| **Top bar** | shared chrome: mark, tabs, progress, clock |
| **Table row** | nine columns, no badges. A console row is a line of text |
| **Detail field** | one ShopDeck fact, label left, value wrapping right |
| **Choice** | icon, label, keycap. Selected: raised fill, copper border |
| **Input** | text or number field |
| **icon/\*** | 18 Lucide glyphs (ISC), imported as vectors at 20px |

### Icons

- **Lucide, imported as SVG**, never redrawn from rotated rectangles and
  circles — that is how icons end up subtly broken.
- Authored at 24px, resized to 20, so the 2px stroke scales to ~1.67 and
  matches the type weight.
- Stroke is **bound to a variable**, so icons re-colour with the mode.
- Where an icon sits inside a component instance it is an **`INSTANCE_SWAP`
  property**, not a detached copy — one Tab component serves both tabs.
- **Icons support, they do not lead.** The signature of this design is the
  keycap. On a button the order is always: icon, label, key.

### The rules this direction adds

- **The number is the hero.** 52px mono, tracked −2%. Nothing competes.
- **Every action carries its key.** If an action has no key, it does not belong
  on this screen.
- **Mono for anything you read aloud or compare**: money, times, pincodes,
  phone numbers, order refs. Sans for everything you only read.
- **No shadows.** Depth comes from the three-step surface ramp.
- **One accent.** Dial, Confirm, Save, the active tab. A second colour of
  similar weight anywhere weakens all four.
- **Column widths are set by the longest real value**, not by eye —
  `cancel_initiated` and `refused, wanted prepaid` both have to fit.
- **Once an icon carries the meaning, shorten the label.** "Confirm the order"
  became "Confirm" the moment it gained a tick.

### Do not

- Put the accent behind a whole rail or card
- Add a chart — this screen is a worklist, not a report
- Move `text/muted` in either direction; 4.6:1 on `bg/rail` is the margin
- Let the queue rail become sortable or filterable; that is screen 2's job
- Use a glyph the font does not carry. `⎋` and `↵` are not in Geist Mono and
  render as empty boxes — spell them `esc` and `enter`
- Put an icon on something that already reads clearly. Half the screens here
  have four icons or fewer

> Every customer name, phone number and address in the Figma file is invented
> and checked against the real database before use. Real orders never leave the
> local SQLite file.

### Built

This direction is no longer only a Figma file — it is the running app.

| Figma frame | Route |
| --- | --- |
| Call console | `/` |
| All orders | `/orders` |
| Order detail | `/orders/<id>` |
| Connect | `/` when no grant exists |
| Queue cleared | `/` when the queue empties |

Four notes where the code had to decide something the frames could not:

- **Which order is in hand** is a query param, `/?at=<order_id>`. That makes Skip,
  `J`/`K` and clicking a queue row the same mechanism, and it survives a refresh.
- **The keyboard presses the on-screen buttons** rather than calling the actions
  directly, so there is exactly one code path per action and a shortcut cannot
  quietly diverge from the label beside it.
- **Confirmation status is derived from the outcome**, never asked for twice. Two
  fields that must agree are one field.
- **Disconnect is not on the page.** It sits inside the top-bar status menu, behind a
  native `<dialog>` confirmation that states the true consequence — orders and notes
  are kept, only the sign-in is forgotten.

Direction A is kept verbatim in `docs/direction-a/` rather than deleted. Sections 1–10
above still describe it exactly.

### Paging and search

Two behaviours the frames did not cover, added once the table met real data:

- **The table pages at 20.** Filter, search, count and page are one SQL `WHERE`
  clause, so the chip counts, the `1–20 of 35` line and the rows on screen are
  computed from the same predicate and cannot drift. Out-of-range pages clamp.
- **Search fires ~300ms after the last keystroke**, not per keystroke and not on
  submit. It stays a real `<form method="get">`, so Enter still works with
  JavaScript off — the debounce is an enhancement, never the mechanism.
- Paging keeps its keys, like everything else: `[` and `]`, with `/` to jump to
  the search and `Esc` to leave it. A disabled Previous stays in the layout
  rather than disappearing, so the row does not shift as you page.

## 12. Voice calls

Outbound only. The design question was not how to receive a webhook — it was
what a webhook is *allowed to do* to an order a human may also be working on.

Four rules, all in `CallsRepo` rather than the route, so they hold however the
delivery arrives:

1. **`confirmed_by_agent` is a distinct outcome from `confirmed`.** A voice
   agent scoring intent from a transcript and a seller hearing the customer's
   tone are not equally reliable. Merging them makes "which one actually
   predicted delivery" unanswerable three months from now, which is exactly the
   question worth asking.
2. **Connected but undecided writes nothing.** No clear `order_confirmation`
   means the order stays pending and goes back to the human queue. A customer
   saying *"haan haan theek hai"* to end an unwanted call must not become a
   confirmation that ships a parcel.
3. **A human's decision wins.** The rollup applies only while the order is
   `pending`. A late delivery is stored as evidence, never on top of a person.
4. **Re-delivery is idempotent.** Upsert on `attempt_id`, and `call_attempts`
   recomputed as a `COUNT` rather than incremented — Sarvam retries up to 200
   deliveries per request, and an attempt count that drifts upward with the
   retry schedule is worse than no count at all.

The table is keyed on `attempt_id`, not `interaction_id`: the latter is null
precisely when the call did not connect, and those attempts are the ones a
seller most needs to see. A delivery we cannot match to an order is stored with
a null `order_id` rather than dropped.

Verification is `src/voice/verify.ts`, kept pure: HMAC-SHA256 over
`"<timestamp>." + rawBody`, computed on the raw request bytes because
re-serialising parsed JSON changes key order and breaks the signature for
reasons that are miserable to debug. Deliveries outside a five-minute window are
refused, in both directions.
