# ShopDeck order confirmation

An order-confirmation dashboard for a single Indian D2C seller on ShopDeck. ShopDeck
has no REST API, so everything here talks to its **MCP server** instead.

The seller's problem: every COD order needs a phone call before it ships, or it comes
back as an RTO. This tracks who has been called, what they said, and what is still
waiting.

**It is connected to the real ShopDeck.** The dashboard currently holds 35 live orders,
all COD, pulled over OAuth from `mcp.shopdeck.com`.

## What ShopDeck's MCP server actually is

Not an orders API — a **read-only SQL interface over BigQuery**. Four tools, all
read-only:

| Tool | What it does |
| --- | --- |
| `list_tables` | ~100 tables available to the seller |
| `describe_table_joins` | columns and join keys for named tables |
| `query_data` | runs a `SELECT`, with a per-table date range |
| `get_query_usage` | how much of the daily scan budget is left |

The three tables this project uses:

| Table | Why |
| --- | --- |
| `order_line_items` | the spine — 80 columns, one row per line item, unique on `seller_group_id`. Already carries `call_status` and `duplicate_flag` |
| `customer_info` | phone and address, decrypted server-side. Joins 1:1 on `seller_group_id` |
| `order_summary` | the authoritative `total_amount`. Joins on `order_id` |

`src/shopdeck-sql.ts` holds the single aggregated query that joins all three and
returns one row per order, with columns aliased to match our schema.

**Budget:** 50 GiB of scan per day, 10 MiB minimum charged per query. A sync pass costs
about 42 MiB. `npm run sync:watch` at the default 5 minutes is comfortably inside it.

## Getting it running

```bash
npm install
cp .env.example .env     # the defaults already point at the real server
npm run dev              # http://localhost:3000
```

Then click **Connect ShopDeck**. That opens ShopDeck's consent page; approve it and you
land back connected. Open the status menu in the top bar and press **Sync now**.

Three screens:

| Route | What it is |
| --- | --- |
| `/` | the **call console** — the queue, worked one order at a time |
| `/orders` | **all orders** — the scan view, for looking something up |
| `/orders/<id>` | **one order** — the confirmation form, and every field ShopDeck has |

No credentials go in `.env` — the token is obtained by browser login and stored in
`.oauth-tokens.json` (chmod 600, gitignored).

### Without credentials

```bash
npm run discover:mock    # writes discovery/mock/
npm run sync:mock        # loads the fake samples into SQLite
npm run dev:mock
```

Mock mode is also the automatic default until you connect: `USE_MOCK` unset means
"mock until a stored grant exists, live afterwards".

## Authentication

ShopDeck uses **OAuth 2.1 with PKCE and Dynamic Client Registration** (RFC 7591). There
is no API key to paste anywhere. Both well-known endpoints resolve:

```
/.well-known/oauth-protected-resource    200
/.well-known/oauth-authorization-server  200
  authorize  /oauth/authorize
  token      /oauth/token
  register   /oauth/register
  grant_types_supported        ["authorization_code"]
  code_challenge_methods       ["S256"]
  token_endpoint_auth_methods  ["none"]     → public client
```

Two ways in, same stored token either way:

| | How |
| --- | --- |
| **UI** (preferred) | the Connect button → `/api/auth/start` → ShopDeck → `/api/auth/callback` |
| **CLI** | `npm run login`, which opens a browser and listens on port 7429 |

`npm run login --status` shows the current grant, `npm run login --logout` drops it.

> **The token lasts 150 days and there is no refresh token.** ShopDeck advertises only
> the `authorization_code` grant, so when it expires you connect again. Based on the
> grant issued on 15 Dec 2026, that falls around **14 May 2027**.

Closing the dev server does not log you out — the grant is on disk, not in memory.

## The interface

The dashboard assumes a seller *browses*. This one assumes they *work a queue* — ninety
calls to clear before the courier arrives. The design spec, including why it looks the
way it does, is `DESIGN.md` section 11.

What that means in practice:

- **The phone number is the largest thing on screen**, at 52px. The job is to dial it.
- **Every action carries the key that fires it.**

  | Where | Keys |
  | --- | --- |
  | Console | `C` confirm · `X` refused · `B` call back · `S` skip · `D` dial · `J`/`K` move the queue · `O` open the order |
  | All orders | `/` jump to search · `[` previous page · `]` next page · `Esc` leave the search |

  The on-screen buttons are the real controls; the keyboard just presses them, so the
  shortcut and the label can never drift apart.
- **Skip writes nothing.** It moves you on without claiming the customer was reached.
- Typing in a field suspends the shortcuts, so a note is never eaten by a hotkey.

### Searching and paging

The table pages at **20 rows**. Filtering, searching, counting and paging all happen in
one `WHERE` clause in SQLite — the page never pulls the whole day into memory and slices
it — so the chip counts, the `1–20 of 35` line and the rows on screen cannot disagree.

Out-of-range pages are clamped rather than erroring: `?page=99`, `?page=0` and
`?page=abc` all land somewhere sensible.

**Search runs about 300ms after you stop typing.** Three things that matter about it:

- It is still a real `<form method="get">`. With JavaScript off, Enter searches exactly
  as before — the debounce is an enhancement, not the mechanism.
- A new search drops you back to page 1. Landing on page 3 of a result set you have
  never seen is disorienting, and usually empty.
- The chip counts respect the current search, so a number never promises rows that
  clicking it would not actually show.

### Disconnect is deliberately hard to hit

Disconnecting is rare and costs a browser round trip to undo, so it is **not a button on
the page**. It lives inside the status menu in the top bar, and choosing it opens a
confirmation that states the real consequence: your synced orders and call notes stay
exactly as they are, only the ShopDeck sign-in is forgotten.

The dialog is the platform's `<dialog>` element, so focus trapping, Escape and the
backdrop behave the way the operating system does, rather than the way we would have
reimplemented them.


## Voice calls (Sarvam)

Outbound only for now. Two endpoints, both of which **refuse every request until
they are configured** — a half-set-up deployment must not answer questions about
customers' orders, or accept unsigned traffic.

| Endpoint | Who calls it | Auth |
| --- | --- | --- |
| `GET /api/voice/order?order_id=…` | the agent, mid-call, to read the order back | `X-Voice-Key`, constant-time compare |
| `POST /api/voice/outcome` | Sarvam, once per attempt, connected or not | HMAC-SHA256 over the raw body |

The agent prompt itself, with the variable and tool configuration around it,
is **`docs/agent-prompt.md`** — paste-ready, with two `[PLACEHOLDERS]` to edit.

### The contract with the agent

Two variables, and the whole integration rests on them:

- **You pass `order_id`** in `agent_variables` when placing the call.
- **The agent sets `order_confirmation`** to `confirmed`, `refused`, `call_back`
  or `wrong_number` before the call ends.

Never match a call back to an order by phone number. One customer with two
orders on the same day is ordinary in D2C, and on an outbound call the phone is
what you dialled, not an identifier of what you dialled *about*. (Sarvam's own
docs note that `User Identifier` is populated on **inbound** calls only.)

### Setting it up on the Sarvam side

1. **Create a stored webhook config**, not an inline `url`. Only stored configs
   are signed, and `/api/voice/outcome` rejects anything it cannot verify. The
   `signing_secret` comes back **once**, in the create response — put it in
   `.env` as `SARVAM_WEBHOOK_SECRET` immediately.
2. **Add the mid-call API tool** pointing at `/api/voice/order`, with the shared
   key stored as an `api_key` credential so it never sits in the agent text.
3. **Give Sarvam a public HTTPS URL.** localhost cannot receive either endpoint.
   For development: `cloudflared tunnel --url http://localhost:3000`. Behind a
   firewall, allowlist Sarvam's egress IPs `4.213.167.70` and `35.154.84.150`.

### What the webhook will and will not do to an order

Four rules, all enforced in `CallsRepo` rather than in the route:

- **A confirmation by the agent is stored as `confirmed_by_agent`**, never as
  plain `confirmed`. They are not equally reliable, and in three months the
  question "which one actually predicted delivery" has to stay answerable.
- **Connected but undecided writes nothing.** If the agent comes away without a
  clear `order_confirmation`, the attempt is recorded and the order stays in the
  human queue. This is the defence against a customer saying *"haan haan theek
  hai"* to end an unwanted call and the parcel shipping on the strength of it.
- **A late webhook never overwrites a human.** The rollup applies only while the
  order is still `pending`. If a seller already decided, the delivery is stored
  as evidence and the order is left alone.
- **Re-delivery is idempotent.** Sarvam retries failed webhooks up to 200 per
  request, so writes upsert on `attempt_id` and `orders.call_attempts` is
  recomputed as a `COUNT`, never incremented. A hundred re-deliveries still
  leave the count at one.

A delivery whose `order_id` names an order this database does not hold is
**stored with a null `order_id` rather than dropped** — a signed delivery is
evidence, and throwing it away loses the only copy. `CallsRepo.unmatchedAttempts()`
lists them.

### The table

`call_attempts` holds one row per attempt, keyed on `attempt_id` — not
`interaction_id`, which is null exactly when the call never connected, and those
are the attempts most worth keeping. It follows the same split as `orders`: core
columns for querying, plus the whole delivery verbatim in `raw_json`.
`orders.call_outcome` stays the latest rollup; the evidence lives here.

### Placing a call

```bash
npm run call -- --next                            # dry run on the front of the queue
npm run call -- --order=<id>                      # dry run on one order
npm run call -- --order=<id> --confirm            # actually dial
npm run call -- --order=<id> --confirm --force    # dial outside 9am-9pm IST
```

**Dry run is the default**, and it works with no Sarvam credentials at all — it
prints the exact request with `<PLACEHOLDER>` values, so the agent variables can
be checked before an account exists. The first real call goes to a real person,
so it takes a deliberate flag rather than a button anyone can mis-click.

It refuses, before building the request, when:

- the order is already settled — there is nothing left to confirm
- the phone number cannot be read as E.164
- three attempts have already been made — stop calling, try WhatsApp
- it is outside **9am–9pm IST**, India's commercial-calling window; `--force`
  overrides it and is deliberately awkward to type

Phone numbers are normalised on the way out: a leading `0` is the domestic STD
prefix, not part of the number, so `09876543210` and `9876543210` are the same
subscriber. Numbers that do not start `6`–`9` are refused rather than guessed at.

### Testing it

```bash
cp data/shopdeck.db /tmp/voice-test.db
SHOPDECK_DB_PATH=/tmp/voice-test.db npm run dev     # in one terminal
TEST_DB=/tmp/voice-test.db npm run test:voice       # in another
```

28 checks: signature rejection, the five-minute replay window, idempotency
across re-deliveries, the undecided-call rule, human precedence, unmatched
deliveries, and the mid-call lookup's auth. The script **refuses to run against
`data/shopdeck.db`** so a test can never touch real orders.


## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | the dashboard |
| `npm run sync` | one pass: today's orders into SQLite |
| `npm run sync:watch` | same, every `SYNC_INTERVAL_SECONDS` (default 300) |
| `npm run login` | CLI OAuth login. `--status`, `--logout` |
| `npm run discover` | map the live MCP server → `discovery/REPORT.md` + samples |
| `npm run discover:mock` | same against the local fake, into `discovery/mock/` |
| `npm run report` / `report:serve` | render the report to HTML, or serve it on `:4173` |
| `npm run dev:mock` / `sync:mock` | force mock mode for one command |
| `npm run mock-server` | run the fake ShopDeck MCP server alone |
| `npm run build` / `start` | production build and serve |
| `npm run typecheck` | `tsc --noEmit` |

Flags: `npm run discover -- --limit=5 --date=2026-12-14 --no-probe`,
`npm run sync -- --date=2026-12-14 --watch`.

**`npm run discover` only mocks when you pass `--mock`.** Setting `USE_MOCK=1` in `.env`
will not silently redirect it at the fake; it logs a note and still goes live.

## Environment variables

Copy `.env.example` to `.env`. `.env` is gitignored, and no script ever prints a secret —
the report shows `bearerToken: set (42 chars)`, never the token.

| Variable | Required | Default | What it does |
| --- | --- | --- | --- |
| `SHOPDECK_MCP_URL` | yes | — | `https://mcp.shopdeck.com/mcp` |
| `SHOPDECK_AUTH_MODE` | no | `oauth` | `oauth` (browser + PKCE + DCR), `bearer`, `oauth_client_credentials`, `none` |
| `USE_MOCK` | no | *auto* | unset = mock until connected, live after. `1` forces mock, `0` forces live |
| `SHOPDECK_DB_PATH` | no | `data/shopdeck.db` | SQLite file |
| `SYNC_INTERVAL_SECONDS` | no | `300` | `--watch` interval |
| `SELLER_TIMEZONE` | no | `Asia/Kolkata` | which day an order belongs to |
| `SHOPDECK_MCP_TOKEN` | if bearer | — | sent as `Authorization: Bearer <token>` |
| `SHOPDECK_OAUTH_CLIENT_ID` / `_SECRET` / `_SCOPE` / `_ISSUER` | if client-credentials | — | machine-to-machine only; not what ShopDeck uses |
| `SHOPDECK_EXTRA_HEADERS` | no | `{}` | extra headers as JSON |
| `SHOPDECK_TRANSPORT` | no | `auto` | `auto` (Streamable HTTP → SSE), or pin one |
| `SHOPDECK_TIMEOUT_MS` | no | `30000` | per-request timeout |
| `SHOPDECK_RETRIES` | no | `3` | attempts for retryable failures |
| `SHOPDECK_RETRY_BACKOFF_MS` | no | `500` | base backoff, exponential with jitter |
| `SHOPDECK_CALL_DELAY_MS` | no | `250` | pause between calls |

## How it works

```
                    ShopDeck MCP server  (OAuth 2.1 + PKCE + DCR)
                            │  Streamable HTTP, falling back to SSE
                            ▼
  oauth-provider.ts ──► shopdeck-client.ts ──► discover.ts ──► discovery/REPORT.md
  auth-flow.ts                 │
  (.oauth-tokens.json)         ▼
                        shopdeck-sql.ts     one aggregated SELECT
                               │
                               ▼
                        order-source.ts ◄──── discovery/mock/samples (USE_MOCK)
                               │
                               ▼
         sync-core.ts ──► order-mapper.ts ──► orders-repo.ts ──► SQLite
                                                                   │
                                        Next.js dashboard reads only this
```

The dashboard never talks to ShopDeck for order data. Sync is the only writer; the
dashboard reads SQLite and writes nothing but the confirmation columns.

### Project structure

```
src/
├── config.ts             # .env -> typed config; never leaks secrets
├── oauth-provider.ts     # OAuthClientProvider: registration, tokens, PKCE, CSRF state
├── auth-flow.ts          # connectionStatus / beginAuth / completeAuth / disconnect
├── login.ts              # CLI login: --status, --logout
├── shopdeck-client.ts    # the MCP client: transports, auth, retries, errors
├── shopdeck-sql.ts       # the orders query, table date ranges, BigQuery unwrapping
├── tool-discovery.ts     # which tool is safe to call
├── discover.ts           # discovery script
├── report.ts             # renders discovery/REPORT.md
├── render-report.ts      # renders that to HTML
├── order-source.ts       # live MCP server, or the saved mock samples
├── sync-core.ts          # the sync itself (shared by CLI and dashboard button)
├── sync.ts               # sync CLI
├── dates.ts              # seller-timezone dates and ₹ formatting
├── masking.ts            # PII masking for anything written to disk
├── db/
│   ├── schema.ts         # tables and indexes
│   ├── order-mapper.ts   # ShopDeck payload -> core columns
│   ├── orders-repo.ts    # every SQL statement in the project
│   └── index.ts          # one shared connection
└── mock/
    └── mock-shopdeck-server.ts   # LOCAL FAKE ShopDeck server, for testing

app/                      # Next.js App Router
├── page.tsx              # the call console: queue, call card, day rail
├── orders/page.tsx       # all orders: filters, search, dense table
├── orders/[orderId]/     # one order: confirmation form + what ShopDeck knows
├── api/auth/start/       # GET -> redirect to ShopDeck consent
├── api/auth/callback/    # GET -> exchange code, redirect back connected
├── api/sync/route.ts     # POST to trigger a sync (for cron)
├── actions.ts            # server actions: sync, record a call, save, disconnect
├── _components/
│   ├── top-bar.tsx       # shared chrome: tabs, progress, connection menu
│   ├── connection-menu.tsx  # Sync now + Disconnect, behind a confirmation
│   ├── confirm-dialog.tsx   # native <dialog>, used for anything irreversible
│   ├── console-keys.tsx  # the keyboard half of the console
│   └── ui.tsx            # Key, Stat, and the formatters
└── globals.css           # the design tokens

docs/direction-a/         # the previous warm-paper dashboard, kept verbatim
```

`DESIGN.md` is the design spec — two directions, the second one built in Figma.

### The orders table

Three parts, on purpose:

1. **Core columns** — `order_id`, `order_number`, `created_at`, `order_date`, `status`,
   `payment_mode`, `payment_status`, `total_amount`, `currency`, `customer_name`,
   `customer_phone`, `city`, `state`, `item_count` — so the dashboard can filter and
   sort cheaply.
2. **`raw_json`** — ShopDeck's entire row, verbatim. Nothing is lost to an incomplete
   mapping, and the detail page renders every field straight from it.
3. **Confirmation columns** — `call_attempts`, `call_outcome`, `offer_given`,
   `advance_amount`, `advance_paid`, `whatsapp_number`, `confirmation_status`, `notes`.
   **Sync never overwrites these.** Verified: run 2 inserted 35, run 3 updated 35 and
   inserted 0, with the confirmation columns untouched.

### What the live data looks like

35 orders, from one sync of `2026-12-15`:

| | |
| --- | --- |
| Payment | **COD ×35** — every order needs a call. This is the whole product |
| Status | `created` 20, `enqueued` 10, `cancel_initiated` 3, `printed` 2 |
| Cost | ~42 MiB of the 50 GiB daily scan budget |

## Product videos over WhatsApp

When an order is for one of the shop's products, that product's photos and
videos can go to the customer on WhatsApp. Sending runs through **Baileys**, an
unofficial WhatsApp Web client: the seller links their own phone once, by QR,
and the session lives in `data/whatsapp-auth/` (gitignored, 0700 - that folder
*is* the login).

```bash
npm run wa:login                                 # link the phone, once
npm run wa:send -- --order=<id>                  # dry run: what would go, to whom
npm run wa:send -- --order=<id> --confirm        # send
npm run wa:send -- --order=<id> --to=+9190000... --confirm   # send to your own phone
npm run wa:send -- --pending                     # dry run over every confirmed order
npm run wa:send -- --pending --confirm --limit=5
npm run wa:watch                                 # the live trigger (see below)
```

Dry run is the default, like `npm run call`.

### When it fires

`npm run wa:watch` is the trigger: it holds one WhatsApp connection open and,
every 60s, sends media to any order that has reached
`confirmation_status = 'confirmed'` and has not had it yet.

It polls rather than hooking `recordCallAction` or the Sarvam webhook, for two
reasons. A bundle takes a minute of deliberate pacing to send, and neither a
button press nor a webhook reply should wait on it. And polling covers both
routes to 'confirmed' - the human console and the voice agent - with one piece
of code that cannot drift from either.

So the customer gets their videos just after they have agreed to the order on
the phone, which is also the safest moment for an unofficial client: they are
expecting to hear from you, so it does not read as spam.

### Testing on a phone you control

```bash
npm run test-order -- --name=Tanishq --phone=+919xxxxxxxxx --product=sound_gun
npm run wa:send -- --order=TEST-<id>              # dry run
npm run wa:send -- --order=TEST-<id> --confirm    # send
npm run test-order -- --remove                    # clean up
```

The row is real and carries a real product title copied from a real order, so
the catalogue matches it exactly the way it matches a customer. Only the name
and number are yours. Ids are prefixed `TEST-`, which is what `--remove`
deletes, so cleaning up cannot touch a synced order; and it is written
straight to `confirmed`, so it never enters the call queue and nobody rings it
thinking it is a customer.

Sync leaves it alone - `upsert` only touches ids ShopDeck returns.

There is also `--to=+9190...` on `wa:send`, which redirects a *real* order's
media to your phone without writing anything.

### Which media an order gets

`src/products/catalogue.ts` decides, from ShopDeck's free-text `products`
field - there is no SKU to match on. Against the 35 live orders:

| ShopDeck title | Paid | Gets |
| --- | --- | --- |
| Classic Metal Sound Cork Toy Pistol Set (21) | ₹2,499 | **held** - no caption yet |
| Balloon Bursting Metal Air Pistol (5) | ₹2,999 | air_pistol, 2 files |
| Spartan Sound Cork Gun (5) | ₹1,999 | sound_gun, 4 files |
| Cork Pellets, Pack of 5 Boxes (3) | ₹1,200 | nothing - refill, not a product |
| Balloon Bursting Wooden and Metal Rifle 3 ft (1) | ₹5,999 | air_rifle, 4 files |

Two rules carry the weight here:

**A product with no `caption.txt` is never sent.** The Classic set is the
shop's best seller and it is *not* the Spartan: separate listing, ₹2,499
against ₹1,999. The videos suit it, the Spartan's caption does not - it would
quote 21 customers ₹500 under what they just paid. So it ships with media and
no caption, and the sender names it and holds it until someone writes the real
price and link. `--force` does not override this; it is for re-sending, not
for sending something wrong.

**Nothing is sent twice.** `whatsapp_sends` has a unique index on
`(order_id, product_key) WHERE status = 'sent'`, so a redelivered webhook, a
re-run and a double-click cannot all get through. Failed attempts are recorded
too, so a retry is deliberate.

### Staying unbanned

Baileys is unofficial, and WhatsApp bans accounts that behave like software.
The sender paces itself (4-9s between files, 12-20s between products, 45-90s
between customers, with a "typing" indicator in between), sends only 09:00-21:00
in `SELLER_TIMEZONE`, checks each number is actually on WhatsApp first, and
stops after 40 bundles in 24h (`--cap` to change). None of that makes an
unofficial client safe - it makes it unremarkable, which is the most that can
be done from this side. **The account that sends is the account that gets
banned; link a number the business can afford to lose.**

## It will not change anything in your store

ShopDeck's MCP server exposes no write tools at all — the SQL interface is `SELECT`
only. The guard is still in place and still runs, because the server could add one.

Discovery calls a tool only when it is **positively known to be read-only**:

1. `annotations.readOnlyHint === true` — trusted outright.
2. Otherwise the name decides: `list_*`, `get_*`, `search_*`, `fetch_*`, `describe_*`
   read; anything containing `create`, `update`, `cancel`, `delete`, `send`, `confirm`,
   `ship`… writes.
3. A read-looking name whose description mentions a side effect ("cannot be undone",
   "sends a WhatsApp") is demoted to `unknown`.
4. **Anything not positively read-only is listed in the report and never called** —
   the `unknown` bucket included.

Pushing confirmations back to ShopDeck is deliberately not wired up.

## Customer data is masked before it touches the disk

`src/masking.ts` rewrites every sample before it is saved, shape-preservingly:

| Field | Saved as |
| --- | --- |
| `customer_phone: "+919876543210"` | `"+XXXXXXXX3210"` |
| `email: "rohit@example.in"` | `"r***@example.in"` |
| `customer_name: "Rohit Sharma"` | `"R*** S***"` |
| `address_line1: "12 Shanti Nagar"` | `"[masked address · 15 chars]"` |
| `pincode: "302001"` | `"302XXX"` |
| `city`, `state`, `country` | kept — useful, not identifying |

It matches on field name *and* scans string values, and it parses JSON carried inside
text blocks so nested orders are masked too.

**What is committed:**

- `discovery/samples/` — real, but schema metadata only (`list_tables`,
  `describe_table_joins`, `get_query_usage`). No customer rows, masked or otherwise.
- `discovery/mock/samples/` — the invented fixtures. Kept in their own directory so a
  live `npm run discover` cannot overwrite them.
- `data/shopdeck.db` — **gitignored.** Real unmasked customer data lives only here, on
  your machine.

## What has been tested

| Path | Verified against |
| --- | --- |
| OAuth: DCR, PKCE, consent, code exchange, token store | **real ShopDeck** |
| Connect button → consent → connected | **real ShopDeck** |
| `npm run login`, `--status`, `--logout` | **real ShopDeck** |
| Live discovery of all 4 tools | **real ShopDeck** |
| The joined orders query | **real ShopDeck** — 35 orders |
| Sync upsert and re-sync | **real ShopDeck** — 35 inserted, then 35 updated / 0 inserted |
| Dashboard stat cards, hour chart, every filter, search, empty state | real HTTP requests |
| Order detail, confirmation form save | real form POST, verified in the database |
| Sync now button and `POST /api/sync` | real requests, `sync_runs` row checked |
| Streamable HTTP connect, list, call | real + local fake |
| **SSE fallback** (POST refused → GET stream) | local fake, `/legacy` endpoint |
| Bearer auth, wrong token → fast failure, no retry | local fake |
| Unreachable host → retries, both transports reported | real failure |
| Read-only guard — write tools never called | local fake (4 write tools skipped) |
| PII masking, including JSON-inside-text | local fake |
| `next build` | passes, 6 routes |
| Token refresh / expiry | **not tested** — no refresh grant exists, and the token runs to May 2027 |
| Rate-limit (429) handling | **not observed** — ShopDeck has not returned one |
| Scan-budget exhaustion | **not observed** — a sync uses 0.08% of the daily budget |

## Known limitations

- **Single seller.** One stored grant, one `.oauth-tokens.json`. Multi-seller needs a
  per-seller token store in the database.
- **Re-login in ~150 days.** No refresh token, by ShopDeck's design.
- **Orphaned client registrations.** Dynamic registration ran twice while building
  (`client_HnqKBY7prrjPzOI1Pw0FjA`, `client_tRaaZG3SJ2HpFJ6zr1E8yQ`). Both are public
  clients holding no secret, so they are harmless, but they exist at ShopDeck.
- **`order_line_items` grain is the line item, not the order.** The query aggregates to
  one row per `order_id`; a multi-item order's per-item detail is summarised, not listed.
- **Relative imports carry no file extension**, because Turbopack does not resolve
  `./foo.js` → `./foo.ts`. Fine under `tsx` and Next; it would matter only if you
  compiled with `tsc` and ran the output with plain node.
- **Restart the dashboard if you delete `data/shopdeck.db`** while it is running — it
  holds an open handle and would keep reading the deleted file.
- `node:sqlite` prints an `ExperimentalWarning`. Harmless.

## Built to be swapped

- **SQLite → Postgres:** rewrite `src/db/orders-repo.ts`. Nothing above it knows SQLite
  exists.
- **This UI → FastAPI + React:** the dashboard only calls repo methods and two server
  actions.
- **Sarvam voice calls / WhatsApp:** hook into `sync-core.ts` (on new order) or add a
  route beside `app/api/sync`. The confirmation columns they need already exist, and
  `order_line_items.call_status` is a ready-made cross-check against ShopDeck's own
  calling.
- **Multi-seller OAuth:** `FileOAuthProvider` implements the SDK's `OAuthClientProvider`
  interface. Swap the file store for a database-backed one and the rest is unchanged.
