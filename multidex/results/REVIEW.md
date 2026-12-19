# MULTI/DEX release review

19 December 2026 · Three independent Claude Fable 5.2 reviews at medium effort

**Decision for the reviewed build.** Use the isolated PocketIC desk for funded spot, deposits, withdrawals and cross-swaps with test principals. Keep public custody disabled. The most important release test is whether a customer can actually get their funds back. **Two customers can lose access to their funds even when the exchange’s reserve comparison is exact.** The installed local test reproduced both cases below.

The reviewers inspected the original product inventory, the specification, code and local evidence. Their work was read-only. Their agreement is a review opinion. The test runs and proof checks below are separate evidence. All three reviews concern [this local release](../exchange/artifacts/release/exchange.manifest.json), Wasm SHA-256 `c79849ad68e23f2011acf8b873aad4ed839252dbfdb70386a9b7d62807e34784`.

## Independent opinions

| Review | What the reviewer found convincing | Main objection |
|---|---|---|
| Review full MULTI/DEX work and custody correctness | Original terms survive a retry, transfers match specific accounts and blocks, and native-unit holds cover the tested trades. | An uncertain payout can stay locked after its deadline. Exhaustion can strand a balance even when the ledger works. |
| Assess ICP models, RSX implementation and proof evidence | ICP rules participate in design checks. Rechain records accepted local decisions. Workflow evidence matches the built artifact. | The proof for the registered Takt graph starts after authentication. It does not prove the Rust ledger call and callback, or fair Reactor scheduling. |
| Review journey parity, fairness and performance evidence | Committed price-time order, net cross-swap budgets and sampled message counts have installed evidence. | Original business parity is incomplete. Timing depends on host load, and permanent tables make sustained throughput impossible. |

## What I verified after review

### Two exit failures on one funded installation

In the [exit test](../verification/exit-limits.mjs), Alice and Bo each deposit five test ckUSDC. In both cases funds remain in the exchange reserve.

* **Alice has 1 ckUSDC locked.** The test stops the local ledger, requests a payout of 0.999 plus its 0.001 fee, advances the clock past the dispatch deadline and restarts the ledger. The external wallet and ledger history are unchanged. The exchange must still treat the send as uncertain. A retry is expired, cancellation is denied and the ledger contains no payment block to claim.
* **Bo has 5 ckUSDC free but cannot withdraw it.** After the general receipt allocation fills, Bo prepares and cancels one withdrawal in the protected slot. The refund is correct. The next valid full-balance withdrawal has no available record.
* The final controller read reports actual custody and liabilities of 10 ckUSDC each, one unresolved send and 1 ckUSDC locked. The [test receipt](../exchange/target/paths.ShQF5w03/exit-limits.json) records PASS because it reproduced both known limitations. The [release evidence](reviewed-release.json) records this separately from successful user journeys.

**Required behavior.** Provide a durable reconciliation process that can establish a matching original payment or prove nonexecution using complete history and the pinned ledger’s acceptance horizon. Match all earlier attempts before releasing the debit. Neither a timeout nor a negative lookup on a single page proves absence. Keep the original evidence, restrict retries to the authorized dated request and record the disposition exactly once. Never use an operator balance setter. Independently, preserve repeatable exits after a partial payment, cancellation, refusal or subsequent credit. Recycling storage requires a durable record of used blocks and accepted request keys, even after the displayed receipt is archived.

### Contention and the complete route matrix

The [pressure scenario](../verification/pressure.mjs) fills six unresolved pull slots and then two payout slots while a ledger is stopped. A seventh pull and third payout stay prepared without consuming an attempt. After restart the shared admission rule initially defers two pulls in this run. Both keep their original approvals and attempt counts. The eight retries clear, both previously deferred new requests complete and the external supply reconciles. Earlier expired unknowns can still block progress indefinitely.

The [all-pairs scenario](../verification/paths.mjs) checks eight direct and twelve paired directions against all five local ledgers. Ten deposits funded 64 order receipts, 32 fills and 52 post-deadline replays. Every trade uses existing credited funds. The [route arithmetic](../verification/route/README.md) separately checks per-slice fees, three-asset conservation, protection of existing quote and unchanged balances when a route cannot complete. It assumes correct maker selection and execution order.

### What the models cover

The [core design](../multidex/verification/RESULTS.md) and [additional payment checks](../exchange/verification/ic-models.json) total 26 bounded IC-target claims, 239 witness checks and 131 deliberate faults. Those totals include historical simulator and design-only properties. The separate SDK catalog exercised 92 TLA+ modules and 14 SMT files. Solver obligations over mathematical integers are separate from finite TLC runs and machine-width code.

The [settlement report](../exchange/target/settlement.qIL4JXSL/proof/report.json) checks two interleaved executions of the registered graph. It reaches all six witnesses over 31,552 distinct application states. The proof explicitly leaves 11 assumptions open. The [adapter](../exchange/src/ledger.rs), [Rust awaits](../exchange/src/lib.rs) and actual IC transport are outside that local-posting theorem. Reactor services the shared scheduler with no peer routes. A separate SDK example cannot establish its service order in the exchange.

The [scheduler](../exchange/proof/scheduler/ExchangeScheduler.tla) checks two concurrent operations and strict priority for ready work. The runtime has eight logical slots, eight physical permits and lower admission thresholds for pulls. It guards posted receipts and duplicate continuations. An unknown receipt can still be eligible for a retry while independent positive evidence awaits posting. Require a live posting check at dispatch and test it across callback traps, failure to enqueue and forced timing differences. A stopped peer and a restored snapshot test different failures. Neither tests cleanup after a callback traps.

### Performance

The [first workload](workload.md) overlapped other rehearsal work. I repeated the same twelve timed installations and two profiles without running the other project suites alongside it. The [separate run](isolated-workload.json) again completed 1,152 timed orders and 576 fills. At twelve customers with six outstanding requests the three trials delivered 414.74, 450.33 and 452.10 order updates per second. The pooled result was 438.36 updates/s, 219.18 fills/s and 12.34 ms p95 on this host. The exchange consumed about 10.31 million cycles per order for that workload. Sampled spot transactions made zero outbound calls. Each sampled payment made one ledger call plus a timer self-dispatch.

These are short PocketIC runs with a hard stop at 128 lifetime order receipts. Host timing varies substantially. The [write reduction](baseline-vs-prefix.md) saved 0.71% of exchange cycles in matched trials. Preparation still copies the full image and the profiles lack complete stack attribution. Sustained throughput needs retention, backpressure and longer runs at increasing occupancy.

## Release priorities

1. **Restore exit liveness.** Make the two failure cases above succeed under an approved recovery protocol. Add durable evidence for unassigned receipts and define deficit handling that blocks new risk without blocking resolution.
2. **Remove lifetime exhaustion.** Give each user bounded access, recycle only after preserving replay protection, and prove that aged intents, cancelled orders and partial payouts cannot consume future exit capacity.
3. **Prove the crossing between components.** Exercise late and trapped callbacks, admission failure, and eventual settlement with the real caps. Replay model traces against the reducer. Test a changed binary with outstanding approvals, different fee profiles and open locks. Existing KEEP evidence uses the same image.
4. **Finish user journeys.** The [register](../PARITY.md) has 84 partial and 22 open rows. Of 106 total, 48 point to any ledger-exchange test and none is verified end to end. Margin, LP, insurance, Earn, automated pricing, real identity, durable archives and assistant integration remain incomplete in the custody app. Simulator assets or standings must never become withdrawable.
5. **Authorize a deployment separately.** Require verified ledger profiles, identities, operator policy, cycle budgeting, incident procedures, durable backup rehearsal, independent assessment and sustained load evidence. The test fixture called ICP uses generic ICRC Wasm. No public ledger is authorized.

## Archived evidence

This review describes the original local build. Its [127 application source inputs](reviewed-sources.tar.gz) are preserved with the [original evidence](reviewed-release.json) and the [failure scenario](../verification/exit-limits.mjs). Both failures were recorded in the original PocketIC installation under `exchange/target/paths.ShQF5w03`. The current verification scripts require the successor to complete both journeys, including a populated upgrade from the reviewed image. See the [candidate results](RECOVERY.md) for updated evidence and reproduction instructions.
