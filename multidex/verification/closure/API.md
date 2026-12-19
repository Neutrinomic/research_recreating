# Recovering an ordinary order after a missing reply

This contract applies to a single ordinary order placed by an enrolled test account on the [local exchange](../../exchange/README.md). It covers limit, immediate-or-cancel, fill-or-kill and post-only orders. For a transfer, swap, replacement or staged instruction, use that instruction's own receipt.

## From the trading desk

1. Reopen the original exchange and account. Use the pending request to check status. A full book can refuse an order without leaving a receipt. A still-pending order looks the same. Never infer a refusal from an empty result.
2. If the order exists, read its ticket, fills and remaining hold. It can still trade. Cancel the remainder separately in **My orders**.
3. If there is no ticket, choose **Review closing unused key**. Check the original market, side, quantity, price, deadline, key, account and installation. **Never close a key used as a wallet payment memo.** A payment made without a prepared deposit ticket may be on the ledger even though there is no local record. Closing that key prevents a later claim under it.
4. Choose **Close unused key** within 90 seconds to prevent any later order under that key. The exchange may return the original order if placement won the race. Neither outcome places another trade. A timeout, error or lost reply leaves the marker in place. Check again before making another decision.

The [desk](../../exchange/client/desk.js) verifies the original terms, installation, owner and pending request generation. It checks status again before offering consent and uses a browser lock for writes. A restart or a second tab cannot supply consent. A matching ticket must have an ordinary origin and keep the same ID as fills advance. Older desk images without this capability cannot close keys. The local identity selector and browser storage are test fixtures.

## Wire contract

The [query and update](../../exchange/src/spot/query/recovery.rs) both take the seven original placement fields in Wire order. The caller supplies authority. There is no owner override.

```text
order_recovery     (asset u8, key u64, side u8, amount u128, price u128, kind u8, deadline_ns u64)
close_unused_order (asset u8, key u64, side u8, amount u128, price u128, kind u8, deadline_ns u64)
→ { code u8, state u8, asset u8, key u64, side u8, amount u128, price u128,
    kind u8, deadline_ns u64, revision u64, order Option<Order> }
```

Use a nonzero key. Assets 1–4 are ckBTC, ckETH, ICP and ckSOL with 8, 18, 8 and 9 decimals. Amount is in base atoms. Price is ckUSDC per whole base token at eight decimals. Cash has six decimals. Side 0 buys and 1 sells. Kinds 0–3 are limit, IOC, FOK and post-only. Preserve the exact IC nanosecond deadline, including zero. Use integers or decimal strings across the browser boundary. The original expiry can have passed. Recovery remains available during a trading pause.

| Code | State | Interpretation |
|---|---|---|
| 0 | 0 | The query found no decision. It authorizes no action and says nothing about a delayed message. An unseated caller sees revision zero. |
| 0 | 1 | The key is permanently closed for this caller. The revision is the original closure revision. There is no order. |
| 0 | 2 | The original ordinary order was accepted. Read its current ticket, which can be live or archived. The revision is the current projection. An expired ticket may still show a hold pending cleanup. |
| Nonzero | 0 | Keep the request pending. No new closure was recorded by this call. |

Codes include 1 for caller restrictions, 2 for market, 5 for invalid terms, 7 for a capacity refusal, 8 for an unenrolled account on update, 10 for another use of the key or mismatched terms and 251 for inconsistent stored data. Treat any unexpected response as inconclusive. The [client validator](../../exchange/client/recovery.mjs) also checks the receipt's amounts and fee bounds. A later empty query cannot undo a confirmed closure.

For example, the bid `(1, 135, 0, 100000000, 1000000000, 0, 0)` requests 1 ckBTC at 10 ckUSDC. If accepted, it can reserve 10.01 ckUSDC. Closing this unused key changes no balances. Another owner can use 135 independently. Even if a matching order has since fully filled, its receipt wins over a closure request.

## Commit and limits

The [owner lookup](../../exchange/src/venue/seal_api.rs) includes retired transfers and compacted tickets. A fresh closure commits one [Rechain action](../../exchange/src/venue/reducer.rs) with operation 36 in a single IC turn. The [reducer](../../exchange/src/venue/seal.rs) inserts the exact terms under the owner's seat and key and increments the venue revision. It uses no order ID, sweep, timer job, ledger call, trading fee or hold. A matching receipt replays without another record. A competing order or transfer always sees the earlier committed decision. Both swap keys and a replacement's new key are checked before changing the book.

[Root v10](../../exchange/src/root/memory/v10.rs) attaches [venue v8](../../exchange/src/venue/memory/v8.rs). Rebinding validates the closure index. Compaction never recycles it. The limit is 128 closures per seat across all markets, at most 2,048 across 16 seats. The [journal](../../exchange/src/history.rs) reserves its last 1,024 of 65,536 entries for protected work. A closure cannot consume this reserve. Existing receipts remain readable when new closures cannot be admitted.

An unresolved marker can still block new desk instructions when the owner cannot establish a decision. A separate authorized withdrawal on another key remains subject to ordinary available balance and journal rules. Lost browser state, an unavailable journal and a conflicting payment require separate recovery. No general guarantee of eventual resolution follows from these checks.

## Local verification

The [ICP model](../admission/README.md) checks both orderings and delayed responses. The [installed exchange test](../admission-order.mjs), [withdrawal schedules](../admission-exit.mjs), [browser restart](../admission-browser.mjs), [KEEP transitions](../keep-closure.mjs) and [capacity profile](../admission-cost.mjs) exercise the local application separately. [Five injected traps](seal_rollback.py) use disposable instrumented images. No live network, public identity or real funds participate.
