# ShopDeck MCP discovery report

Generated 2026-12-15T06:26:30.225Z · run took 1.7s · mode: **live**

## 1. Transport and authentication
| Property | Value |
| --- | --- |
| Endpoint | https://mcp.shopdeck.com/mcp |
| Transport used | **streamable-http** |
| Auth mode | oauth |
| Server identity | shopdeck-mcp-server v0.1.0 |
| Connect time | 298 ms |

### Transport negotiation
| Attempt | Transport | Result | Tries | Time | Detail |
| --- | --- | --- | --- | --- | --- |
| 1 | streamable-http | connected | 1 | 298 ms | - |

### Server capabilities
```json
{
  "tools": {
    "listChanged": true
  }
}
```

### Client configuration (secrets omitted)
| Setting | Value |
| --- | --- |
| url | https://mcp.shopdeck.com/mcp |
| authMode | oauth |
| transport | auto |
| timeoutMs | 30000 |
| retries | 3 |
| retryBackoffMs | 500 |
| callDelayMs | 250 |
| extraHeaders | none |
| oauthFlow | authorization code + PKCE, dynamic client registration |
| oauthScope | not set (server default) |
| token | stored by `npm run login`, not in .env |

## 2. What the server exposes
| Kind | Count |
| --- | --- |
| Tools | 4 |
| read-only | 4 |
| write / state-changing | 0 |
| unclassified | 0 |
| Resources | 0 |
| Resource templates | 0 |
| Prompts | 0 |

### Tool index
| Tool | Access | Basis | Required args | Called? |
| --- | --- | --- | --- | --- |
| `list_tables` | read-only | no annotation; name starts with a read verb | - | yes |
| `describe_table_joins` | read-only | no annotation; name starts with a read verb | - | yes |
| `query_data` | read-only | no annotation; name starts with a read verb | `query`, `tables_included` | skipped |
| `get_query_usage` | read-only | no annotation; name starts with a read verb | - | yes |

## 3. Every tool and its inputs

### `list_tables` - List queryable tables
- **Access:** read-only (no annotation; name starts with a read verb)
- **Description:** Lists the tables available to query_data. For each table, returns its name, a description, and its queryable columns (name, type, description). Always call this before query_data to discover what's available and how to reference it.

This tool describes each table on its own. For how they fit together — which column uniquely identifies a row and which column to join two tables on — call describe_table_joins, which covers the order, catalogue, shipment and customer tables.

**Inputs:** none

<details><summary>Full input schema</summary>

```json
{
  "type": "object",
  "properties": {},
  "$schema": "http://json-schema.org/draft-07/schema#"
}
```

</details>

### `describe_table_joins` - How the tables join together
- **Access:** read-only (no annotation; name starts with a read verb)
- **Description:** Returns a short guide, as markdown, to the order, catalogue, shipment and customer tables: what one row of each represents, which column uniquely identifies it, and which column to join it to the others on. Read it before writing a query_data call that spans more than one table — several of the joins are not guessable from the column names, and the wrong key silently drops or duplicates rows rather than failing.

It covers the non-event tables only; the storefront event tables are not in it. It takes no arguments and reads no data, so it costs nothing against the scan budget. Use list_tables for the full column list of any single table.

**Inputs:** none

<details><summary>Full input schema</summary>

```json
{
  "type": "object",
  "properties": {},
  "$schema": "http://json-schema.org/draft-07/schema#"
}
```

</details>

### `query_data` - Run a scoped analytical SQL query
- **Access:** read-only (no annotation; name starts with a read verb)
- **Description:** Runs a read-only analytical SQL SELECT across one or more tables returned by list_tables. Each table listed in tables_included is made available to `query`, already filtered to the current seller and to that entry's dateRange — write `query` exactly as if these were ordinary tables (e.g. `SELECT t.col, COUNT(*) FROM t GROUP BY 1`). Call list_tables first to see the available tables and columns; never guess or hard-code a table name.

Time zone: every timestamp column in the data is stored in UTC, while each entry's dateRange is applied as an inclusive IST (Asia/Kolkata) calendar-date range. So the rows handed to `query` are already the right IST days - but any further time filtering, grouping, or bucketing inside `query` has to convert from UTC itself (see the `query` field's description).

Restrictions on `query`: must be a single SELECT statement referencing only the tables supplied in tables_included; no semicolons, backticks, comments, or DDL/DML (INSERT/UPDATE/DELETE/CREATE/DROP/etc.) — these are rejected. Every table used in `query` must appear in tables_included with a dateRange. You may freely alias tables/columns within `query` (e.g. `AS x`), just never use any of these names as a table name or alias: orders, orderitems, ndrs, ndractions, customer_products, customer_skus, customer_products, customer_skus, catalogues_media, customer_details, dropped_customer_details, add_to_bag_clicked, app_loaded, app_opened, bag_icon_clicked, bag_modal_opened, banner_clicked, bumper_landing, buy_now_clicked, cancel_clicked, cancel_order_clicked, cancel_reason_submitted, Charged, chatwithus_ctaclicked, checkout_address_filled, checkout_cta_clicked, checkout_external_event, checkout_initiated, checkout_input_filled_errors, checkout_mobile_bumber_filled, checkout_mobile_number_fill_clicked, checkout_online_payment_method_changed, checkout_online_payment_method_selected, checkout_online_payment_page_opened, checkout_order_confirmed, checkout_page_opened, checkout_page_skipped, checkout_popup_opened, checkout_started, checkout_triggered, checkout_widget_fill, collection_page_opened, continue_shopping_clicked, coupon_page_opened, coupon_widget_scrolled, cta_clicked, events_table_template, exit_getctaclicked, exit_popupclosed, exit_popupshown, experiment_viewed, first_open, free_gift_icon_clicked, free_gift_popup, free_gift_product_page, home_page_opened, login_auto_otp_read, offer_applied, offer_clicked, offer_sheet_cta_clicked, offer_sheet_opened, order_cancelled, order_details_page_opened, order_failed_opened, order_page_opened, order_pending_opened, order_success_opened, otp_verification, payment_gateway_event, payment_mode_selected, payment_screen_opened, product_page_image_viewed, product_page_loaded, product_page_not_found, product_page_opened, product_removed, product_shared, product_viewed, rating_review_clicked, rating_review_feedback_cta_clicked, rating_review_feedback_page_opened, rating_review_feedback_submit_clicked, rating_review_page_opened, replace_bag_popup, return_exchange, sd_post_order_survey_form_submitted, sd_sso_ip_address, sd_sso_operation, sd_sso_token_assigned, sd_sso_token_exists, sd_sso_user_details_assigned, sd_sso_user_details_exists, search_clicked, search_results_fetched, search_screen_loaded, size_variation_clicked, testimonial_clicked, ui_element_clicked, view_bag_clicked, widget_clicked, widget_scrolled, widget_viewed, WidgetViewedEventSchema.

**Inputs**

- query: string (**required**) - A single SQL SELECT statement referencing only the tables listed in tables_included. You may alias tables/columns freely (e.g. `AS x`). No semicolons, backticks, comments, or DDL/DML statements, and never use any of these as a table name or alias: orders, orderitems, ndrs, ndractions, customer_products, customer_skus, customer_products, customer_skus, catalogues_media, customer_details, dropped_customer_details, add_to_bag_clicked, app_loaded, app_opened, bag_icon_clicked, bag_modal_opened, banner_clicked, bumper_landing, buy_now_clicked, cancel_clicked, cancel_order_clicked, cancel_reason_submitted, Charged, chatwithus_ctaclicked, checkout_address_filled, checkout_cta_clicked, checkout_external_event, checkout_initiated, checkout_input_filled_errors, checkout_mobile_bumber_filled, checkout_mobile_number_fill_clicked, checkout_online_payment_method_changed, checkout_online_payment_method_selected, checkout_online_payment_page_opened, checkout_order_confirmed, checkout_page_opened, checkout_page_skipped, checkout_popup_opened, checkout_started, checkout_triggered, checkout_widget_fill, collection_page_opened, continue_shopping_clicked, coupon_page_opened, coupon_widget_scrolled, cta_clicked, events_table_template, exit_getctaclicked, exit_popupclosed, exit_popupshown, experiment_viewed, first_open, free_gift_icon_clicked, free_gift_popup, free_gift_product_page, home_page_opened, login_auto_otp_read, offer_applied, offer_clicked, offer_sheet_cta_clicked, offer_sheet_opened, order_cancelled, order_details_page_opened, order_failed_opened, order_page_opened, order_pending_opened, order_success_opened, otp_verification, payment_gateway_event, payment_mode_selected, payment_screen_opened, product_page_image_viewed, product_page_loaded, product_page_not_found, product_page_opened, product_removed, product_shared, product_viewed, rating_review_clicked, rating_review_feedback_cta_clicked, rating_review_feedback_page_opened, rating_review_feedback_submit_clicked, rating_review_page_opened, replace_bag_popup, return_exchange, sd_post_order_survey_form_submitted, sd_sso_ip_address, sd_sso_operation, sd_sso_token_assigned, sd_sso_token_exists, sd_sso_user_details_assigned, sd_sso_user_details_exists, search_clicked, search_results_fetched, search_screen_loaded, size_variation_clicked, testimonial_clicked, ui_element_clicked, view_bag_clicked, widget_clicked, widget_scrolled, widget_viewed, WidgetViewedEventSchema. TIMESTAMP columns hold UTC instants, always - so any time handling you write inside `query` must convert explicitly, e.g. DATE(ts_col, 'Asia/Kolkata') to bucket by IST day, DATETIME(ts_col, 'Asia/Kolkata') for an IST wall-clock value, or EXTRACT(HOUR FROM ts_col AT TIME ZONE 'Asia/Kolkata') for an IST hour. Grouping or filtering on a raw timestamp column buckets by UTC day, which begins at 05:30 IST and will not match the seller's own daily numbers.
- tables_included: array (**required**) - Every table referenced in `query`, each with the date range to scope its data by.

<details><summary>Full input schema</summary>

```json
{
  "type": "object",
  "properties": {
    "query": {
      "type": "string",
      "description": "A single SQL SELECT statement referencing only the tables listed in tables_included. You may alias tables/columns freely (e.g. `AS x`). No semicolons, backticks, comments, or DDL/DML statements, and never use any of these as a table name or alias: orders, orderitems, ndrs, ndractions, customer_products, customer_skus, customer_products, customer_skus, catalogues_media, customer_details, dropped_customer_details, add_to_bag_clicked, app_loaded, app_opened, bag_icon_clicked, bag_modal_opened, banner_clicked, bumper_landing, buy_now_clicked, cancel_clicked, cancel_order_clicked, cancel_reason_submitted, Charged, chatwithus_ctaclicked, checkout_address_filled, checkout_cta_clicked, checkout_external_event, checkout_initiated, checkout_input_filled_errors, checkout_mobile_bumber_filled, checkout_mobile_number_fill_clicked, checkout_online_payment_method_changed, checkout_online_payment_method_selected, checkout_online_payment_page_opened, checkout_order_confirmed, checkout_page_opened, checkout_page_skipped, checkout_popup_opened, checkout_started, checkout_triggered, checkout_widget_fill, collection_page_opened, continue_shopping_clicked, coupon_page_opened, coupon_widget_scrolled, cta_clicked, events_table_template, exit_getctaclicked, exit_popupclosed, exit_popupshown, experiment_viewed, first_open, free_gift_icon_clicked, free_gift_popup, free_gift_product_page, home_page_opened, login_auto_otp_read, offer_applied, offer_clicked, offer_sheet_cta_clicked, offer_sheet_opened, order_cancelled, order_details_page_opened, order_failed_opened, order_page_opened, order_pending_opened, order_success_opened, otp_verification, payment_gateway_event, payment_mode_selected, payment_screen_opened, product_page_image_viewed, product_page_loaded, product_page_not_found, product_page_opened, product_removed, product_shared, product_viewed, rating_review_clicked, rating_review_feedback_cta_clicked, rating_review_feedback_page_opened, rating_review_feedback_submit_clicked, rating_review_page_opened, replace_bag_popup, return_exchange, sd_post_order_survey_form_submitted, sd_sso_ip_address, sd_sso_operation, sd_sso_token_assigned, sd_sso_token_exists, sd_sso_user_details_assigned, sd_sso_user_details_exists, search_clicked, search_results_fetched, search_screen_loaded, size_variation_clicked, testimonial_clicked, ui_element_clicked, view_bag_clicked, widget_clicked, widget_scrolled, widget_viewed, WidgetViewedEventSchema. TIMESTAMP columns hold UTC instants, always - so any time handling you write inside `query` must convert explicitly, e.g. DATE(ts_col, 'Asia/Kolkata') to bucket by IST day, DATETIME(ts_col, 'Asia/Kolkata') for an IST wall-clock value, or EXTRACT(HOUR FROM ts_col AT TIME ZONE 'Asia/Kolkata') for an IST hour. Grouping or filtering on a raw timestamp column buckets by UTC day, which begins at 05:30 IST and will not match the seller's own daily numbers."
    },
    "tables_included": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "table_name": {
            "type": "string",
            "description": "An exact table name returned by list_tables. Call list_tables first."
          },
          "dateRange": {
            "type": "object",
            "properties": {
              "startDate": {
                "type": "string",
                "pattern": "^\\d{4}-\\d{2}-\\d{2}(T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?Z?)?$",
                "description": "Inclusive start of the date range to scope this table's data by, as an IST (Asia/Kolkata) calendar date - YYYY-MM-DD. Any time component is ignored."
              },
              "endDate": {
                "type": "string",
                "pattern": "^\\d{4}-\\d{2}-\\d{2}(T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?Z?)?$",
                "description": "Inclusive end of the date range to scope this table's data by, as an IST (Asia/Kolkata) calendar date - YYYY-MM-DD. Any time component is ignored; the whole IST day is included."
              }
            },
            "required": [
              "startDate",
              "endDate"
            ],
            "additionalProperties": false,
            "description": "Required date range for this table — every table used in `query` needs one."
          }
        },
        "required": [
          "table_name",
          "dateRange"
        ],
        "additionalProperties": false
      },
      "minItems": 1,
      "description": "Every table referenced in `query`, each with the date range to scope its data by."
    }
  },
  "required": [
    "query",
    "tables_included"
  ],
  "additionalProperties": false,
  "$schema": "http://json-schema.org/draft-07/schema#"
}
```

</details>

### `get_query_usage` - Check the remaining query scan budget
- **Access:** read-only (no annotation; name starts with a read verb)
- **Description:** Reports how much of this seller's BigQuery scan budget has been used in the current window, and how much is left. Every query_data call is priced with a dry run first and refused if it would not fit in the remaining budget, so call this when a query has been rejected, or before running a deliberately broad one, to decide how much to narrow it. The budget is a byte count — it is spent by how much data a query reads, which is driven by the dateRange and the number of columns selected, not by how many rows come back. Narrowing dateRange and selecting only the columns you need are the two things that reduce it.

Two things about the numbers. Any query that touches a table bills at least min_bytes_per_query even if it reads less than that, so ten small queries cost ten times the minimum while one query answering the same ten questions costs it once — prefer combining work into a single query over splitting it up. And bytes_remaining is the raw budget left, while bytes_usable is what can actually be spent: once the remainder falls under the per-query minimum nothing more can run, and bytes_usable reports 0.

**Inputs:** none

<details><summary>Full input schema</summary>

```json
{
  "type": "object",
  "properties": {},
  "$schema": "http://json-schema.org/draft-07/schema#"
}
```

</details>

## 4. Which tools give orders
| Need | Tool | Notes |
| --- | --- | --- |
| All / filtered orders | not found |  |
| Today's orders | not found |  |
| One order in full | not found |  |
| Search | not found |  |
| Counts / totals | not found |  |

## 5. Order fields
_No order-shaped payload was returned, so no field inventory could be built._

## 6. Pagination and date filtering
_Not probed._

## 7. Error and rate-limit behaviour
| Measure | Value |
| --- | --- |
| Tool calls made | 3 |
| Fastest | 44 ms |
| Slowest | 350 ms |
| Mean | 151 ms |
| HTTP 429 seen | no |
| Failure kinds seen | none |

**Rate limiting**

- No HTTP 429 was seen across 3 calls spaced 250ms apart. That is not proof of a generous limit - it only means this run stayed under it.

## 8. Write-back tools (listed, never called)
Discovery refuses to invoke these. They are what Phase 2 would use to push a confirmation result back into ShopDeck.

_The server exposes no write tools._

## 9. Saved samples
| Tool | Arguments | Status | Payload | Items | Time | File |
| --- | --- | --- | --- | --- | --- | --- |
| `list_tables` | - | ok | json-text | 101 | 350 ms | `samples/list_tables.json` |
| `describe_table_joins` | - | ok | text | - | 59 ms | `samples/describe_table_joins.json` |
| `query_data` | - | skipped | - | - | - | - |
| `get_query_usage` | - | ok | json-text | - | 44 ms | `samples/get_query_usage.json` |

## 10. PII masking
_No PII-shaped values were found in the saved samples._

## 11. Warnings from this run
- Skipped query_data: no safe value for query, tables_included
- No order list tool was identified, so pagination and date filters were not probed.
