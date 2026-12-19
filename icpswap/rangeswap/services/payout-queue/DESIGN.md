# Show the owner every outstanding payout

## What the original service does

The pinned [getUserWithdrawQueue](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapPool.mo#L588-L605) filters by caller and totals item amounts for each token. Its [item](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/Types.mo#L329-L344) has a transaction, caller, token, source, destination, amount, fee and optional memo. The worker can remove a row before a ledger response. An empty queue alone cannot establish payment.

## Owner decision

[J4 and J17](../../../SPEC.md) require a reconnecting user to distinguish available credit from a promised or uncertain payment. Use the existing [C14 owner activity reader](../owner-activity/README.md) to return one caller's summary. It is a read-only wallet operation. No new method on the pool, no additional authority, no sorting by expected delivery, and no new ledger call.

* Report the original pool, creation, registry, ordered ledgers and caller on every completed result. Identify each item by admission slot and outgoing leg. Keep the original request's lane, number, direction and position or order when present. Preserve the exact wallet destination including a 32-byte subaccount. The source is the pool's default account. Memo is unavailable from this query. Never derive it from a request number.
* Show two gross totals with authorized fees and the amount that would arrive if all legs paid under those terms. These fees have not been confirmed. Keep the owner's available credit and incoming funding separate. Nothing shown here is a proof of non-execution. Retain the reader's next actor and advice. Never send or retry a transfer.
* Count outgoing reservations, including transfers in flight, unknown outcomes, fee holds and disputes. Omit incoming pulls, absent legs, paid receipts, released credit and dust. A single transaction can contribute two items. Equal request numbers on ordinary, token 0 renewal and token 1 renewal histories represent three different requests.
* Follow pending-only pages in descending physical order. Continue past empty pages with a cursor. Validate every page through the signed-in reader, reject repeated requests in one lane and reconcile the complete sum on each side against the matching reserve. Do not mix versions, issuances, callers or filters.
* Let the caller set a page budget and cancel a slow read. On a missing page, exhausted budget, malformed data, changed snapshot or disconnected wallet, discard the unfinished result. A new review starts at the head. Allow a single request only for a complete small history. The caller must not mistake a truncated response for an empty queue.

## Local checks

Check the finite model first. Exercise synthetic mixed lanes and two-leg requests, then run the installed pool with both fixture ledgers. Reconcile amounts against the existing withdrawal and LP receipts and the owner balances at each checkpoint. Test disconnection, a change between pages, return of held credit, a different owner's activity, recovery by block, withdrawal after retirement and final closure. Keep historical method ratings separate from this client projection.
