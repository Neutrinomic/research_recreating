# Replace a resting order and recover the outcome

**Local PocketIC only.** The exchange uses test principals and five valueless ICRC ledgers. This is the [C4 trade contract](../../MULTIDEX.md#c4-trade-and-cancel) for the R-10 recovery journey.

## What the customer approves

1. Select your resting order in the [maker desk](../../exchange/client/maker.mjs). Check the market, side, unfilled quantity and current hold.
2. Review a **full new quantity**, limit price, expiry, fees and required funds. Fills before acceptance remain final. Only the remaining hold is released. The successor uses the full quantity you approved even if the original partially filled during review. Pool cash and payout locks stay unavailable.
3. Confirm once. The replacement is a plain limit on the same book and side. It loses time priority and may execute immediately, even when replacing a post-only order. **The old order can be cancelled even if the new one fails.**
4. Check the cancellation and placement separately. Refresh the wallet, orders and fills before taking another action. A successful placement can already be filled, expired or cancelled by the time you read it.

The [upstream implementation](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L14108-L14173) also cancels first and keeps the cancellation on placement failure. It accepts eligible staged orders by placement ID and [stages the new limit](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L13972-L14002). Here the parent must already be resting. A released limit with a resting remainder is eligible under its original request key. Pending stages have a [separate release policy](../../exchange/src/venue/release.rs).

## Wire contract

The [update](../../exchange/src/maker/api.rs) takes `replace_order(old_key, key, amount, price, deadline_ns)`. Both keys are positive u64 values scoped to the IC caller. Use the parent's request key and a fresh successor key. Amount and price are u128 integers in base ledger atoms and 10⁻⁸ ckUSDC per whole base token, respectively. The u64 deadline is an absolute IC timestamp in nanoseconds. Zero means no hard expiry.

| Returned flags | Code | Effect |
|---|---|---|
| `cancelled=false, placed=false` | Examples include 7 busy, 8 missing parent, 10 conflict, 13 closed | This request made no replacement. An independent expiry sweep may have run. Refresh before deciding whether to try again. |
| `cancelled=true, placed=false` | 3 paused, 5 invalid terms, 6 insufficient funds, 7 capacity, 12 deadline | Cancellation committed. No successor ticket, ID, fill or fee. The new key is spent. |
| `cancelled=true, placed=true` | 0 | Cancellation and placement committed. The new ticket gets a fresh ID linked to the parent. |

Code 7 alone cannot resolve the outcome. A ready stage or protected journal space can block admission before cancellation. A capacity refusal during placement has different consequences.

For example, the [trade scenario](../replace-trade.mjs) gives Alice 4.99 free ckUSDC and 10.01 held on her bid. Releasing it makes 15 available. The replacement needs 20.02, so the exchange returns code 6 with cancellation true. The 15 in her pool and 0.501 reserved for a payout stay untouched. Returning pool cash later brings her free balance to 30. The same replacement still returns code 6. Only a new authorization can place an order.

## Lost reply

Keep the same desk origin, browser storage, exchange and customer. Check the pending request without submitting another trade. The [desk](../../exchange/client/replacement.mjs) compares the saved consent, owner, market, parent ID, keys, side, quantity, price and deadline with the returned evidence.

* Ask [`replacement_receipt(key)`](../../exchange/src/venue/replacement_api.rs) as the original caller using the **successor** key. A recorded decision returns the three update fields plus `key`, `rule`, `old_key`, `asset`, `side`, `amount`, `price`, `deadline_ns`, `revision` and `when_ns`. Rule 1 is the local rule. Verify both tickets through `order_status([old_key, key])`. The cancelled parent must hold zero. A refusal has no successor.
* A valid lookup with no decision echoes the key with code 0, both flags false and all remaining fields zero. Forbidden callers receive 1. Eligible callers querying key zero receive 5. An empty lookup alone cannot distinguish rejection from delayed delivery. Without a matching returned rejection, the desk keeps a lost update unresolved. Do not infer success from two similar orders or resubmit under a fresh key.
* Exact retries of committed terms return the saved flags and code before checking current funds, deadlines or price rules. Changed terms conflict with code 10. Either committed outcome protects the key across trades, swap legs, stages, payments, key closures and pool actions. Other principals have independent keys.

## Persistence and limits

[Action 41](../../exchange/src/venue/replacement.rs) projects both steps and records one Rechain revision for the decision. An armed maker lease renews once. No ledger call or Takt payment is required. Failure to commit the replacement publishes neither step. Compaction archives the cancelled parent before installing the new working book.

[Root v12](../../exchange/src/root/memory/v12.rs) converts supported previous roots directly. [Venue v10](../../exchange/src/venue/memory/v10.rs) starts the decision index empty on conversion. Linked legacy successes still replay. A [legacy cancellation alone](../replacement/README.md) cannot recover a refused successor's terms or reason.

The index grows within the 65,536-record journal. A nonempty index requires a journal scan at rebind. Validation compares action inputs, ticket links and independent outcome counts. Counts cannot distinguish every combination of altered rows. The [bounded ICP model](../replacementic/README.md), [native tests](../../exchange/src/venue/tests/replacements.rs), [installed trades](../replace-trade.mjs), [browser recovery](../replace-browser.mjs), [KEEP](../keep-replacements.mjs) and [changed-rule exercise](../replace-rule.mjs) cover separate parts of this contract. The changed rule is confined to a disposable local image.
