# Reading and cancelling a funded staged limit

This is the local v9 extension to the [v8 methods](../staging/API.md). It uses the same owner principal, request key, native token atoms, E8 prices and IC nanoseconds. It makes no business calls to other canisters. The executable definitions are in [stage_api.rs](../../exchange/src/venue/stage_api.rs) and [stage_views.rs](../../exchange/src/spot/query/stage_views.rs).

## Place an order

Use `stage_limit(asset, key, side, amount, price, epoch, deadline_ns)` only after confirming that partial fills may occur. The argument widths and return type match `stage_fok`. Both require complete funding. A price round can release the instruction only if it was dispatched strictly after the exchange accepted the order and if the original deadline has yet to pass. The local desk defaults to FOK.

An update returning 0 covers both acceptance and unchanged replay. Read the receipt under the same identity after any uncertain delivery. Reusing the key under a different policy or changing the terms returns 10. A reissued instruction never extends the original deadline. The three-second waiting commitment, refusal during a later active collection and hard expiry also apply to staged limits.

## Read the result

- `stage_detail(key: u64)` returns a record containing a StageReceipt and an optional Order. A missing or foreign key returns a receipt with code 8 and no order.
- `stage_list(before: u64, limit: u8)` returns code, revision, now_ns, next and a list of the same records. Start with zero, then pass the exclusive next ordinal until zero. Limit each request to 1 through 32 records. Restart on a revision change. Code 251 indicates an inconsistent link. Discard that page.
- `protocol_fees(asset: u8)` returns code, vault, treasury and revision. Both balances are u128 atoms of the named asset. An unknown or unconfigured ledger returns 2. Only a member sees the u64 journal revision. These totals describe fee claims inside the venue. They cannot establish how much a ledger holds.

| Receipt status | What the owner can infer | Source of the current hold |
|---|---|---|
| 1 through 9 | Existing FOK decision | Initial reserve at 1, zero for all other FOK statuses |
| 17 | Waiting for price evidence | Initial reserve |
| 18 | A limit received a permanent order ID | Current linked order, including a zero hold if closed |
| 20 | Cancelled before release | Zero |
| 21 | Deadline reached before release | Zero |
| 22 | Disconnected before release | Zero |
| 23 | Venue paused before release | Zero |
| 24 | Pricing epoch changed before release | Zero |
| 25 | The entire projection was refused because an amount could not be represented or credited | Zero |

Only status 18 has an attached order. Treat its receipt as the original release decision. The order carries cumulative filled amount, fee and gross. A subsequent trade can increase all three without changing the receipt. Count only the ticket in a portfolio after release. Read the fill history for actual execution times. A query may report effective expiry before a timer has returned a hold. Check free funds before spending them.

## Exit

Until release, the owner can cancel by request key after the waiting commitment unless a newer qualifying collection is in flight. Once released, either `cancel_stage(key)` or `cancel(key)` closes the public remainder even while a later round is active. The original deadline and disconnect rules still apply. A filled order cannot be cancelled. A repeated cancellation of an already refunded order cannot credit funds twice.

The public ID identifies this ticket in history. **Do not pass it to the key-based methods.** A numeric key and a public ID can coincide on different tickets. The existing `cancel_orders(asset, through)` applies to every eligible public order through a watermark. It can cancel more than one order.

An old v8 desktop can continue to read FOK-only history. Its strict decoder rejects unknown limit statuses on a mixed page. Use the v9 desk for accounts holding either kind of instruction.
