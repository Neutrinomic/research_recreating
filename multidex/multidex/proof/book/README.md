# Resting maker priority and fill-or-kill

`BookPriority` covers the matching step of §4.2–4.3 and acceptance cases T-01 through T-03. It starts at a fresh release with a funded taker and a fixed effective cap. Staging priority has already selected the taker.

## What the reference does

The links below pin `dfinity/public-multidex` at `087d668bfece20ccdc0646e284c55848b8d407ec`.

- [OrderBook.mo, lines 125–135](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/lib/OrderBook.mo#L125-L135) and [508–549](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/lib/OrderBook.mo#L508-L549) order opposing price levels and break ties by timestamp, then ID.
- [MatchingEngine.mo, lines 917–966](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/lib/MatchingEngine.mo#L917-L966) checks price, exclusion and expiry before beneficial ownership. [Expiry includes equality](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L281-L283). The engine [cancels a self-maker](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L6762-L6789) or [a maker unable to fund its slice](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/lib/MatchingEngine.mo#L1089-L1117).
- [The release gate](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L3769-L3805) rejects insufficient or truncated depth. [The walker](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L3297-L3332) charges skipped makers to the visit budget. The reference [allows 256 iterations](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/lib/MatchingEngine.mo#L197).

## Proposed RSX rule

Compute a single private plan for each release. Publish its ordered fills and maker removals together in one IC turn. If a fill-or-kill (FOK) request has any remainder, discard the plan and record refusal. A trap leaves the previous image intact under `ICRules!Commit`.

The distinction matters for sub-unit prices. The reference [depth calculation](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L3334-L3378) can add funded base with a gross quote of zero. [Execution](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/lib/MatchingEngine.mo#L1028-L1051) stops when the taker's remaining slice rounds down to zero and the maker has more available. The model tests this discrepancy under a fixed snapshot. It makes no claim that a deployed market has reached it.

Buy 20.00000001 tokens against 20 at 0.50 followed by 20 at 0.51. The first trade is worth 10 ICPUSD. For the last raw base unit, the gross quote in raw units is ⌊1 × 51 / 100⌋ = 0. An ordinary order can publish the first fill. FOK must leave every maker open and publish zero fills. `CountDust.cfg` deliberately lets a separate preflight count the last unit. TLC then finds one published fill of 2,000,000,000 raw units and one unit left.

## Independent check and limits

The candidate selects the smallest numeric key and walks until it fills the request or reaches a price or work limit. The safety predicate uses the fixed ranking below. It counts eligible predecessors for each maker and checks the exact tape, open orders, cancellations, remainder and refusal flag. The zero-gross example has a separate, explicit expected result.

| Priority | Maker ID | Ask for buy | Bid for sell | Submitted |
|---|---|---|---|---|
| 1 | 4 | 99 | 101 | 4 |
| 2 | 2 | 100 | 100 | 2 |
| 3 | 3 | 100 | 100 | 2 |
| 4 | 1 | 100 | 100 | 3 |

Two or four visits represent short and sufficient work budgets. Each ordinary maker offers one token. IDs 4 and 2 independently vary among funded, excluded, expiring now, own pool, unfunded and expired own pool. IDs 3 and 1 remain funded. The cap admits only the best level or both. The extra zero-gross example varies FOK on and off.

Run the `maker-order`, `reverse-id` and `count-dust` checks through the design plan. Standalone `cdk-rsx model check --target ic` explored 2,306 initial and 6,918 distinct states. Nine witnesses reach a full bid ladder, a buy stopping at a tie, self-cancellation with expiry, an expired own pool with an unfunded maker, truncation, cap rejection, both zero-gross outcomes and rollback. `ReverseId.cfg` picks ID 3 before equal-time ID 2. Both controls refute `BookPriority` after release.

Implementation tests should replay the witnesses with actual orders and inspect the tape, maker states, user notices, hold release and settlement deltas. This finite design assumes fixed maker funding and one turn. It excludes shared balances, pending locks, maker-bound dust cleanup, margin, fees, reservation refunds, retries and later revalidation. There is no execution or progress claim for Rust or installed Wasm.
