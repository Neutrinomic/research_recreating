# RangeSwap build 10

**Local release evidence only. Keep real funds out.** The previous pool could refuse new operations after 32,768 admissions. The [populated upgrade](target/continued-keep10.json) retained that exact prefix and let the existing client trade, change a position, deposit and withdraw again. [Remaining launch conditions](IMPLEMENTATION.md#release-blockers) still apply.

## What users can do

- Inspect the pool’s [capacity](src/book/capacity.rs) before signing. An authenticated wallet sees its own pending funding count and remaining protected withdrawals for each asset. The [single-ledger client](services/exit-capacity/README.md) shows the fee, net amount, expiry, original creation, destination and final-attempt conditions. It rechecks terms before signing and can exit when the other ledger is unavailable.
- Use [trusted ledger discovery](src/recovery/discovery.rs) before requesting a wrong-token return. Inclusion establishes only the pool’s current permission to use this adapter. Confirm origin, holder, amount and fee separately. The [upgrade case](target/trusted-keep10.json) recovered a lost transfer response using ledger evidence without issuing another transfer.
- Inspect the [controller log](src/book/diagnostics.rs). Each page reads up to eight events from the latest 1,000 committed decisions. It omits transfer arguments and customer identities. Its settlement field reports state at the pinned revision. A stale continuation requires restarting at the latest revision. This view cannot explain every refused ingress or replace a certified receipt.
- A controller can [wake stalled workers](src/book/monitor.rs) and request a ledger fee check. The wake respects existing deadlines and authority changes. It cannot authorize another send for an uncertain transfer. [Cycle reporting](test/trusted.mjs) returned all seven attached test cycles.

The legacy withdrawal method can still cross from ordinary to protected capacity between a wallet's last check and admission. Only a full selected balance can then succeed. Review this risk before signing near exhaustion. An accepted operation and final ledger settlement are separate outcomes.

## Limits and invariants

The 32,768-row prefix retains the previous action format. At the point of admission the pool obtains Rechain height from its own Store, after any external coverage checks. A continued ordinary request records that height and uses a distinct action. A replay must reproduce its original decision. Old rows, request numbers, ledger blocks and transfer memos remain allocated.

| Build 10 limit | Consequence |
|---|---|
| 4,096 owners | Closed accounts retain their identity and highest request number. |
| 1,000,000 ordinary row ceiling | Actual remaining capacity can be much lower. No test has filled this pool to one million ordinary operations. |
| 64 positions and 128 initialized ticks | Each open position has closure space. A recipient must have sufficient request numbers. |
| Eight protected withdrawals per asset per owner | The first seven can draw all available credit while another payout remains reserved. The eighth requires no reservation in that asset, no pending funding and no remaining position. |
| 1,065,600 total row slots | The last 65,600 cover all position closes and protected withdrawal slots, including accounts created late. |
| Four million Rechain records and 12 billion logical bytes | The policy bounds modeled entries. Available memory, message limits and operating cycles require separate measurements. |

After the prefix, ordinary admissions leave 80 owner request numbers for 64 closes and 16 withdrawals. Entering the withdrawal tail keeps that owner in exit-only storage mode. A very high request number can also exhaust the ordinary number space. A definitive ledger refusal may use the last protected attempt. There is no permission to release an unknown payment or count a promised payout as spendable.

The conservative reserve is 2,006,881 records. It covers 1,087,457 background entries, 64 closes at 30 entries each and 65,536 withdrawals at 14 entries each. A new ordinary decision must also leave 30 entries for itself and 30 for every pending operation. The calculation charges pending work again at every decision. Completion can free slack. The original 32,768 ordinary admissions plus the full reserve fit even at the worst modeled per-row cost. The [arithmetic check](verification/capacity/History.smt2) includes a deliberately insufficient policy that ignores pending work.

## Verification

| Evidence | Local result |
|---|---|
| [Previous build control](target/continued-full2.json) and [upgrade](target/continued-keep10.json) | 32 owners, 32,768 initial admissions, then 32,780 admissions and 32,818 records. Nine further withdrawals paid once. All eight protected attempts remained on both assets. |
| [Market KEEP](target/release910.json) and [rejection](target/rollback-expected910.json) | Two positions, resting order, completed swap and 20 original records retained. The incompatible fresh image was rejected. The old client still withdrew once after rollback. |
| [Program, interface and reports](evidence/capacity10.json) | All 83 prior method contracts retained. Six new methods. Two unseeded images each passed the same 17 fresh-install checks. |
| [Integrated fixture](target/plan10-integrated/report.json) | 48 checks, including 14 bounded models with 16,825 states, 14 fault controls and 18 installed scenarios. Separate controller-seeded test image. |
| [Capacity](target/capacity-10-plan/report.json), [diagnostics](target/diagnostics-10-plan/report.json), [trust](target/trusted-10-plan/report.json), [restart](target/restart-10-plan/report.json) | 7,741 bounded states, 21 witnessed cases and 18 expected faults. Design-only runs. The diagnostics window test ran in both native suites. |
| [Default](target/native10-plain.log) and [fixture](target/native10-fixture.log) | Each passed 87 native tests and strict Clippy. The excluded certified-history test passed separately with the three private [audit checkpoints](target/audit10.log). |
| [Protected withdrawals](services/exit-capacity/evidence.json) | Full-size images and reduced-limit fixtures exercised separately. The reduced runs checked seven refusals, final-attempt restrictions and payment once the relevant holds cleared. |
| [Registry transition](target/reg10/qualified1/dual.json) | A populated registry and pool kept the original creation and wallet. The registry accepted one exact code transition. The [controller change](target/reg10/qualified1/drift.json) prevented rotation. |
| [Catalog](target/index/catalog-growth-v1/report.json) and [storage run](target/index/catalog-growth-v1-results.json) | 26 checks and a populated upgrade from the prior catalog. Synthetic data occupied 3,064,384 actual records across 64 pools, with 556,859,392 heap bytes. One pool used one million rows. Extra capacity is shared. |
| [Retirement](services/retirement-review/README.md) and [upgrade history](services/upgrades/retention/README.md) | Read-only review of retired pools and operator-local hiding of resolved work. The original journal and unresolved locks survive. Clearance remains disabled. |

## Which image belongs where

| Purpose | SHA-256 of prepared Wasm |
|---|---|
| Previous fresh pool | `b4104e864987658adf6e81c0fc3d064ceb98a5aad47c6dfc1b52448d0241dd9b` |
| Build 10 fresh installation | `562c6c26d8b8078307ddc8eca834abe6393da25e9e5f45edd99f402e8a924ba1` |
| Build 10 successor of the previous fresh pool | `c1f80824e010afd59be5aa6bb09d9923df6014df43bce37c3fd006c65ad15588` |
| Registry with this exact pair | `2257de52b3385595f930ad2695b177d18b7c224b3963c372b5a099e4696c01e1` |
| Catalog with the shared extension | `ec2c14637c8b07d9984d0f1ba55dfb75d60651982da553da84aee34ddc11d8f2` |

The two build 10 pool binaries have equal application sources and Wire interfaces. The compiler remappings differ. The historical source path was used temporarily to build and verify the compatible successor with `--upgrade-from`. Original build 9 sources were restored and verified. The CLI's live-path verifier therefore needs the correct historical tree for that successor. The [independent checker](tools/verify_capacity.py) checks frozen inputs, all prepared outputs and report bindings without unpacking or executing archive content.

Run these in the application directory with the retained target directories. Pin the expected evidence digest independently before trusting local files.

```sh
set -eo pipefail
printf '%s  %s\n' 92ab85bd572b39c93282d25b11a76e789b17c7a9021a7d559c52cfc1e99a2d3d evidence/capacity10.json | sha256sum --check
python3 -I -B tools/verify_capacity.py | cmp evidence/capacity10.json -
z3 verification/capacity/History.smt2
```

The six Z3 results are `unsat unsat sat unsat unsat unsat`. The third query should find a counterexample. These results establish arithmetic implications under stated assumptions. They do not prove universal agreement between Rust and TLA+, liveness under arbitrary outages, production readiness or safety of every ledger.

## Pool costs

[Three paired runs](evidence/paired-build10.json) used fresh pools, identical disposable ledgers and 32 alternating swaps per route per run. They checked amounts and final financial state. The table shows medians of local means. Ledger and client costs are outside these pool figures.

| Case | Pinned ICPSwap | Build 9 | Build 10 |
|---|---:|---:|---:|
| Open an already funded range, million cycles | 90.55 | 32.18 | 32.18 |
| Swap available credit, million cycles | 227.78 | 27.23 | 27.23 |
| Pull, swap and pay out, million cycles | 344.00 | 113.94 | 114.27 |
| Final heap, MiB | 9.69 | 30.06 | 30.06 |
| Estimated idle cost, billion cycles per day | 1.172 | 1.755 | 1.757 |

Build 10 used roughly 0.3% more cycles for a wallet-funded swap than build 9. The idle estimate was approximately 50% above the original pool. The capacity checks do not address idle cost. Recheck both at realistic occupancy before sizing a fleet.
