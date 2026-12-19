# Open-play margin

The [reducer](../margin.rs) and [liquidator](risk.rs) implement part of [§6](../../../MULTIDEX.md#6-margin-pools-and-liquidation). The balances are simulated. Only funded open-play seats can change a pool. A ranked round has no route to this state.

## Recover a trade

Read `margin_state()` as the player. Use its next sequential key for one command. On a lost response, reconcile the same key and payload before continuing. A matching retry within the last four accepted commands returns success. A changed payload or gap returns 10. An older key returns 13 and can never execute again. After creation, use the returned pool list and exact pool ID. Refuse to proceed if the intended pool is absent.

Call `margin_fund` before `margin_open`. An entry refusal leaves its collateral in that pool for retry, repayment or withdrawal. The preview estimates capacity from borrowing room and the release bound. The estimated crossing assumes execution at the bound before fees. Actual execution can cost less, fill partially, be clipped or fail. A successful entry or close means staged. Recheck signed size, both debts, both orders and their cancelled quantities after a later price dispatch. For a close, the remaining authorization shrinks with exposure and expires on a changed episode. It can never finance a reversal.

## Scope and evidence

- Two permanent numbered SOL/ICPUSD pools per seat replace the reference's 64 named pools. Each has one ordinary and one protective slot. There are no cross-market positions or season resets for these pools.
- A separate lender and dealer each start with 1,000 SOL and 1,000,000 ICPUSD. The dealer offers one SOL in each direction per tick shared by all pools in acceptance order. Margin does not match the spot book or borrow LP deposits. Settled fees credit the LP vault and treasury. Realized penalties and write-offs reach the insurance module. Per-loan expected loss is advisory.
- Interest books on touch. Queries show the last committed balances. Preview accrues a discarded copy. Fresh ticks run a bounded sweep before servicing orders. No independent 30-second sweep, provider feed, public risk history or heatmap is included. Only the latest entry, close and liquidation summary remain on the pool.
- The [native tests](tests.rs) include all six values in the eight SOL rows of the [reference fixtures](../../../reference/economics.json). Unbounded fill room maps to the simulator's 10,000 SOL order cap. Run `cargo test --locked --lib margin`. The [installed journey](../../test/margin.mjs) uses [the domain harness](../../test/domains.mjs) with `MDX_DOMAINS=margin`. It covers a refused entry after funding, cancellation, delayed close, repayment, forced liquidation and the signed flip in M-04.
- The [protective-close model](../../proof/reduce/README.md) covers a bounded position and one exit slot. It establishes no general theorem about lending, solvency, service availability or the installed Rust code.
