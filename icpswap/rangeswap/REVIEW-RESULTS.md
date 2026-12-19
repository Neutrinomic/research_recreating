# ICPSwap comparison and review follow-up

**Use disposable local ledgers only.** Four Fable 5.2 reviewers at medium effort compared the pinned ICPSwap backend with RangeSwap. Their reports were static reviews. The paired measurements and installed assertions below are separate experiments. No browser application, public deployment or independent audit is claimed.

The [Neon follow-up](NEON-REVIEW.md) covers the next images, access policy, admission checks, archival receipts, single-asset exits and measured changes in cost. The numbers below remain specific to build 8.

## What changed

| Finding before the changes | Implemented response | Remaining limit |
|---|---|---|
| Trader and LP experience scored 16/24 upstream and 15/24 here. Several messages gave no remedy, and LP rows looked alike. | [Detailed admissions](verification/explain/README.md) keep exact replay behavior and report fee, expiry, policy and other reasons. [One history page](verification/owner_history/README.md) labels operations, signed actions and automatic exits. A full-only quote exposes capacity. [Wallet helpers](test/wallet/README.md) give the next action. | These are client modules. A user study and a deployed wallet are outstanding. |
| Withdrawal availability and fee-hold recovery each scored 3/5 upstream and 2/5 here. | A signed owner can [refresh both fees](test/protection.mjs) and re-preview an exit on the original retired canister. A confirmed BadFee can [return the gross](test/wallet/return.mjs) to the pool. A lost reply leaves it reserved. [Trusted foreign returns](verification/recovery/README.md) use exit rules. | A global one-minute cooldown applies to user requests. The operator path remains available. A missing receipt can block final settlement indefinitely. |
| Unsent payouts could wait for operator intervention. Reopening at the old mode ceiling could disable future protection. | A [Reactor driver](src/payout_timer.rs) rechecks unassigned reservations through Takt on restart, capacity changes and stale tickets. [Guarded modes](verification/protection/README.md) reserve the last transitions for safety. The ordinary build excludes the seeded market. | The history budget remains finite. During the pressure test 383 transfers deliberately stayed unresolved, with no second payment. |
| LP funding could get stuck on a definitive rejection. Position management required raw calls. | The [LP client](services/liquidity-client/README.md) supports all eight owner operations. It journals approvals, distinguishes refusal from unknown, checks both price directions and keeps an explicit minimum. The default has zero tolerance. Optional tolerance is capped at 500 basis points. | Use trusted persistent storage and independent authorization. Neither a transport error nor a ledger duplicate enables a fresh payment. |
| Governance and discovery scored lower. Fee changes, missing replies and old pair keys could block exits and creation. | The [registry](services/registry/README.md) reads its pinned fee, checks coverage before allocating a wallet and preserves retired IDs when a pair is recreated. Lost governance replies require a matching registry-authored record on a recognized module. [Direct discovery](services/index/DISCOVERY.md) checks the authoritative pool when the catalog lags. | No generic governance resend. Unknown commands remain held without proof. Deployment, release upgrades and canister retirement have separate authorization requirements. |
| Rewriting the market on non-trade callbacks wasted work. The original review had no upstream measurements. | [The reducer](src/book/mod.rs) applies a market update only for a new fill. A paired test compiled and exercised the upstream pool locally. | Takt still isolates calls and reserves before dispatch. Eliminating scheduler steps or changing Wasm target requires separate memory and interruption checks. |

No new numerical UX or safety rating was assigned. The measurements below replace the cost estimates for these workloads only.

## Measured pool cost

[Raw runs](evidence/paired-comparison.json) · [Installed experiment](test/compare.mjs) · [Reproduction](evidence/COMPARISON.md)

| Median of three runs | ICPSwap | RangeSwap build 6 | RangeSwap build 8, normal | Build 8 vs ICPSwap |
|---|---:|---:|---:|---:|
| Open an already funded range, million cycles | 90.55 | 32.17 | 32.17 | 64.5% lower |
| Swap pool credit, million cycles per trade | 227.78 | 27.32 | 27.17 | 88.1% lower |
| Pull, swap and pay out, million cycles per trade | 344.00 | 103.78 | 99.43 | 71.1% lower |
| Final Wasm heap, MiB | 9.69 | 30.06 | 30.06 | 3.10× as large |
| Reported idle cost, billion cycles per day | 1.172 | 1.750 | 1.751 | 49.4% higher |
| Local time for pool-credit swap, ms | 36.26 | 7.64 | 7.56 | Shared host |
| Local time for wallet swap, ms | 64.02 | 35.21 | 34.82 | Shared host |

The two implementations matched per-trade gross outputs and end-of-route price, tick, active liquidity, credit, wallet balances, allowances and vault balances. Each run used 32 alternating swaps of 100 atoms per route. Total gross output was 3,122 atoms on the pool-credit route and 3,119 on the wallet route. Each pool ran both routes in sequence. Both used the same fixture code with distinct ledger instances. A 5-second virtual drain followed each route. The RangeSwap wallet path also polled settlement status. Times are local harness observations.

Against build 6, build 8 used 4.20% fewer pool cycles per wallet trade and 0.54% fewer per direct trade. Opening the range cost 680 more cycles. The two local medians fell about 1% in the final series after adding idle-cost telemetry. An earlier series had both rise about 2%. Treat that variation as inconclusive. These images contain multiple changes. The test cannot attribute the change to one optimization. Pool debits exclude ledger canister costs, approval setup, deployment, full indexing and fleet idle time. The upstream observer was an empty local canister, and RangeSwap activity forwarding was off. The idle rate is the final PocketIC management-canister estimate. No run observed a full day. It excludes any background timer work. The [normal memory manifest](target/candidate8/rangeswap.memory.json) places the bootstrap page at 30 MiB. The pinned RSX profile requires 31,522,816 bytes at startup even on a new pool. The initial heap remained flat in these runs. Its 6 GiB address limit is below the Rechain logical byte ceiling of 12 billion. Treat the latter strictly as an accounting bound. No end-to-end mainnet savings estimate follows from this comparison.

### Isolated instruction comparison

[Profile comparison](target/compare-profile8.html) · [Workload and profile data](evidence/build8-workload.json)

Each profile observed one wallet swap after four warmup trades on the seeded fixture. Both had 12 replicated executions and three queries. Replicated instructions fell from 16,777,367 to 15,329,054. Query instructions rose from 1,339,078 to 1,346,060. Mean pages written per writing execution fell from 5.3 to 4.9. The original 64 MiB captures truncated before settlement and were discarded from this comparison. Both fresh captures at 1,024 MiB retained all executions and instructions. The interactive view uses the two summaries because each raw capture exceeds the viewer's 256 MiB decompression limit.

| Seeded build 8 workload | Settled | p50 ms | p95 ms | Settled per second | Million pool cycles per operation |
|---|---:|---:|---:|---:|---:|
| One wallet | 32 | 36.9 | 47.1 | 27.2 | 97.1 |
| One wallet after 64 warmups | 32 | 41.8 | 49.6 | 24.3 | 100.3 |
| Two concurrent wallets | 32 | 41.1 | 53.2 | 44.4 | 64.5 |
| Eight concurrent wallets | 32 | 86.0 | 126.1 | 77.0 | 41.5 |
| Delayed payout | 32 | 279.9 | 318.6 | 3.6 | 97.1 |
| Delayed payout and lost reply | 32 | 296.9 | 388.2 | 3.2 | 142.3 |
| Partial fills across two boundaries | 20 | 56.1 | 112.7 | 13.4 | 107.1 |
| Full-only refunds | 20 | 61.5 | 91.6 | 15.8 | 96.0 |

The separate workload starts its clock at submission, uses a 1,000,000-liquidity fixture, and polls through settlement. The local rate excludes setup time between waves. It is not a mainnet capacity target. Next measure p95 under a larger competing history with activity forwarding enabled, retaining callback and recovery coverage.

### Activity delivery correction

The [initial run](target/e8-forwarding.log) failed. The scenario expected the same charge for every price step and omitted available credits from the custody comparison. The [corrected scenario](test/forwarding.mjs) compares each indexed fee and gross to its operation and checks inventory plus user balances against each vault. Its [rerun](target/e8-forwarding-b.json) verified 96 records with 32 measured after 64 warmups. The pool used 12.329 million cycles per trade with reporting off, and 97.132 million with reporting enabled. The receiver used another 53.795 million. The [build 9 workload](evidence/build9-workload.json) includes the recorded build 8 control and new single and batched tests.

## Verification scope

- Both the [normal image](target/candidate8/rangeswap.manifest.json) and the [seeded simulation image](target/expanded8/rangeswap.manifest.json) passed RSX verification. The Rust tree is the same. Their features, wire exports, and Wasm hashes differ. Build 8 passed 69 ungated pool tests, two Clippy configurations with warnings denied and 18 wallet checks. [Private history](target/audit8.log) separately checked three snapshots through the gated replay test. The RSX builder still reports suggestions about packing bulk Wire fields.
- [Normal-image protection](target/c8-protection.json), [held work and KEEP](target/c8-payouts.json), [capacity](target/c8-payout-pressure.json), [owner history](target/c8-history.json), [fee hold returns](target/c8-wallet-return.json), [retirement](target/c8-retirement.json) and [signed refunds](target/c8-refunds.json) ran on the unseeded image. A prior wallet run hit a simulator tick conflict (HTTP 409) while the environments started in parallel. The harness stopped without replaying the tick. Both [isolated](target/e8-wallet-single.json) and [final](target/e8-wallet-final.json) wallet runs passed on fresh installations.
- On the seeded image [the workload](target/e8-benchmark.json) settled 232 requests in eight cases with no admission refusals, timeouts or terminal backlog. [Per-wave checks](test/benchmark.mjs) confirmed 40 initialized boundary crossings over 20 partial fills. The [official ledgers](target/e8-official.json), [archive receipt verification](target/e8-receipts.json), [backup rehearsal](target/e8-backup.json), [populated KEEP](target/keep8.json) and [rejection control](target/reject8.json) are separate exercises.
- [Seven conditional Takt traces](target/exit-proof/exact-_h364924/results.json) matched 14 checkpoints on the exact seeded build. Altering one observation per trace [prevented every match](target/exit-proof/negative-i95lw87l/results.json). The [42-check plan](target/implementation-uvqfqyut/target/complete/report.json), [funding and payment](target/qualification-_86fsl02/target/qualified/report.json) and [five LP and order traces](target/exit-qualification-y45k6056/target/qualified/report.json) each use a separately built artifact.
- The [registry checks](target/registry/candidate8/report.json) passed against the unseeded image. The [archive verification](target/registry/candidate8-archived.json) pins source and confirms the same executable bytes. Rehearsals exercised [LP funding](target/joined-pinned8-scenario.json), [the position lifecycle](target/joined-pinned8-positions-scenario.json) and [ownership discovery](target/joined-pinned8-discovery.json) across replacement and retirement. The fee-hold example restored 3,451 units to the original owner. The deposit guard left all 36 unfunded principals without a permanent wallet allocation.
- The [fee receiver](target/fees/operator8/report.json) passed a separate 17-check plan. On the [normal pool](target/fees/normal8-market.json) it collected 11 protocol atoms and paid 9 after the fee. Its [upgrade](target/fees/operator8-evolution.json) and [rollback](target/fees/operator8-rollback.json) were separate exercises. The version and controller-only audit now preserve initial configuration for new bindings. The [backup directory](services/backup/operator/README.md) lists authenticated opted-in revisions and verifies them before logical retirement. It cannot restore a live canister.
- The [operator budget](services/operations/README.md) compares the liquid cycle balance with user-defined reserves for pending operations, exits and idle burn. A change to the revision during observation blocks a coverage result. The [installed test](target/c8-budget-final.json) checks retirement, changed observations, low cycles and policy. This is advisory. No automatic top-up, public disclosure of controller-only state or live admission cutoff was introduced.
- See the [declaration inventory](../PARITY.md) for missing and partial behavior. The [release gates](IMPLEMENTATION.md#release-blockers) still apply. The model checks cover finite scenarios. They cannot establish universal correspondence to the Wasm, permanent fund availability, arbitrary migrations, production throughput or security.
