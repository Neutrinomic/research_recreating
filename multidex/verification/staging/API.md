# Staged FOK on the ledger exchange

The existing [customer contract](CONTRACT.md) governs P-03. The earlier order and swap methods keep immediate matching. The new path uses the following local Wire methods. Prices are E8. All clocks are IC nanoseconds. Wire unsigned 64-bit and 128-bit arguments are BigInt in the installed client.

* Update `stage_fok(asset:u8,key:u64,side:u8,amount:u128,price:u128,epoch:u64,deadline_ns:u64) -> u8`. Side 0 buys, 1 sells. Require a fully funded customer, both ledgers configured, current nonzero pricing epoch, positive price, nonzero unique key and deadline strictly after submission, at most 15 seconds later. Status 0 covers both acceptance and unchanged replay. Replaying a terminal order never stages it again. A request conflicting with any earlier use of that customer key returns 10.
* Update `cancel_stage(key:u64) -> u8`. The usual `cancel(key)` on a pending stage uses the same restrictions. Status 0 covers a cancellation or a replay of a safety refund. Code 13 means the order already executed or was killed, 8 means unknown. Code 14 during the three second commitment or while a strictly later round is active. Use the private receipt to resolve every outcome. The existing book cancellation watermark covers accepted book IDs only.
* Update `settle_stages() -> u8`. Anyone can drive one bounded turn of the same FIFO worker that Reactor schedules. No argument can select a winner, market or price. Success including no work returns 0. No automatic retries from a browser.
* Query `stage_status(key:u64) -> StageReceipt` for the caller. Missing code 8. Success code 0. No public lookup by principal. Unavailable identity or non-customer yields an empty or missing result.
* Query `stage_page(before:u64,limit:u8) -> StagePage` returns the caller's receipts newest first. Before 0 starts at the latest owner ordinal. A positive before is exclusive. Limit 1 through 32. The response has code:u8, revision:u64, now_ns:u64, next:u64 (zero if complete, otherwise the last ordinal returned), rows:Vec<StageReceipt>. A revision change invalidates a multi-page snapshot. A guest has no private rows. This page is separate from the existing order and payment APIs.

## StageReceipt

| Wire type | Fields |
|---|---|
| u8 | code, asset, side, status, source |
| u64 | key, sequence, ordinal, epoch, created_ns, deadline_ns, final_ns, order_id, round, dispatch_ns, observed_ns, applied_ns |
| u128 | amount, price, reserved, gross, fee, mark |

Status 1 is held, 2 filled, 3 killed for insufficient eligible depth, 4 owner cancelled, 5 expired, 6 disconnected, 7 paused, 8 pricing epoch reset and 9 released without a fill because the credit could not be represented. Only status 1 keeps the original reserve. The receipt always retains its initial reserved amount. A filled order executes the exact base amount. Other statuses have zero executed amount. A filled or killed order has an ordinary permanent FOK order ID assigned on release and the same key. All earlier refunds have no book ID. Source 1 means primary, 2 fallback. A zero source or clock means absent. Gross and fee are actual cumulative ckUSDC atoms, mark is an indicative USD value with no role in the execution price. Sequence follows the venue's staging acceptance order, ordinal is consecutive per customer.

Business refusals use 1 unauthorized, 2 market, 3 paused, 4 customer, 5 invalid, 6 insufficient, 7 busy or capacity, 8 missing, 10 key or epoch conflict, 12 deadline, 13 terminal, 14 committed and 251 internal. Recheck status after any uncertain delivery. Reconfirm after a refusal without a receipt. A stale public query cannot promise that an update will succeed.
