# USD references on the local ledger exchange

**Release remains on hold.** The [manifest](../exchange/artifacts/marks/exchange.manifest.json) identifies local Wasm `6145fdb9eb3404075a3cfb47bfdc487cfdfb3627954545d2ec629c4e0f162608`. The [previous build](PAIRED.md) used the same five local test assets. Each ledger is an independent instance of the pinned generic ICRC image. All price inputs are scripted. No mainnet testing, live provider requests or deployment took place.

## What a trader sees

Open **Check USD reference** on ckBTC, ckETH, ICP or ckSOL. The [desk](../exchange/client/README.md) can start with an optional local fixture using `--prices`. Without it the reference starts unconfigured. Anyone can request the public snapshot. The local gateway reads at most the selected mark and one round. The browser has no route to set the membership or submit prices.

The [browser test](../verification/price-view.mjs) used 320 and 1280 pixel views. A 100 USD indication was shown separately from the last execution and the quote book. A 90 USD anchor produced a 1,112 bps warning. A subsequent 120 USD candidate stayed pending. The decision and latest diagnostics showed a 204 bps USD/USDT divergence. A fallback of 25 USD on a second market showed the missing currency groups as unavailable. One late reply, a market switch, sign-out and a failed read left the original 9,109,100 quote atoms held. A closure between two reads at the same clock value discards the mismatched diagnostics.

A [separate launcher check](../verification/marks/desk.mjs) opened the loopback desk at 375 pixels, signed out, and read all four seeded markets. It displayed primary values of 60,000 for ckBTC, 3,000 for ckETH and 150 for ckSOL, and a fallback of 7.5 for ICP. Only ckSOL showed an anchor warning. This additional check is outside the 70 installed reports.

The indication is informational. Actual matching requires funded maker prices and the customer's absolute ckUSDC limits. No conversion, collateral valuation, liquidation or payout derives from these USD observations.

## Reviewed decisions

| Case | Local evidence |
|---|---|
| P-01 | [Twelve rounds](../verification/price-quorum.mjs) with nine assigned test principals closed five times by quorum, three times on all replies and three times on timeout. One round was abandoned. Two original Motoko examples exercised early acceptance, late replies and an outlier delaying acceptance. Three survivors could pass at timeout. Two alone could not publish. |
| P-02 | [Clock checks](../verification/price-breaker.mjs) kept the 100 to 103 jump pending at 29 seconds, accepted 103.1 at 30, and distinguished the 300 and 301 second edges. Neither a newer arrival with an old observation nor an older dispatch could replace a newer accepted decision. |
| P-04 | [Fallback checks](../verification/price-breaker.mjs) accepted a 180 second anchor and rejected one at 181. A repeated XRC pricing minute under a new sequence could not refresh the original receipt time. The same evidence could not confirm a pending jump. An independent report could. A primary 301 bps from a fresh anchor still passed with a warning. |
| P-03 | Still partial. The [proposed contract](../verification/staging/CONTRACT.md) specifies private reservations and a trigger strictly after order placement. The installed v7 image leaves existing immediate orders unchanged. It cannot settle an order from that trigger. |

The controller assigns publisher slots and starts rounds. The exchange timestamps arrivals. The [precise rules](../verification/prices/CONTRACT.md) close before incorporating an arrival exactly at eight seconds, abandon an unclosed round at sixteen, and retain diagnostics for less than 120 seconds. [Epoch tests](../verification/price-epochs.mjs) covered eight open rounds, 122 starts, two reused slots and two lost replies. A membership change hides old observations. Scripted principals do not establish economic independence. A report without a pricing minute relies on the assigned publisher for freshness.

## Storage, recovery and local cost

[Root v7](../exchange/src/root/memory/v7.rs) adds a [price owner](../exchange/src/prices/memory/v1.rs). Its local reducer leaves the Rechain custody history and Takt settlement queue untouched. [KEEP](../verification/keep-marks.mjs) preserved direct and partial swaps, a live order and a withdrawal lock when adding the empty price owner to v6. A second upgrade kept the pending jump, anchor and overlapping rounds. A timer published the fallback, a newer primary protected against an older reply and the pending withdrawal paid once. All 54 earlier Wire methods retained their signatures. The new interface adds five updates and two queries.

The [price cost fixture](../verification/price-cost.mjs) recorded 17 windows totaling 19,243,869 IC instructions. Four sends were scheduler self-dispatches for an initial start, a batch start, a batch timeout and an obsolete wake. One timeout turn closed eight rounds on four markets. There were no price-triggered ledger calls. The idle window contained only the requested query. These counts exclude the cost of operating external publishers.

| Local measurement | IC instructions | Sends |
|---|---:|---:|
| One primary report | 417,817 | 0 |
| Quorum report | 422,174 | 0 |
| Wide arithmetic | 533,717 | 0 |
| Anchor report | 416,167 | 0 |
| Read mark | 451,269 | 0 |
| Read sample | 468,898 | 0 |
| Close eight due rounds, including timer work | 2,368,639 | 1 |

The first run of [the profile scenario](../verification/profile-cost.mjs) mixed a new startup timer with profile creation. A fresh measurement isolated one installation self-dispatch costing 1,802,113 instructions and a subsequent idle interval with zero executions. The same ten profile operations then used 11,888,661 instructions and two sends in total, one randomness request and one timer dispatch. The verifier checks the startup, quiet interval and individual customer calls separately.

## Check boundaries

| Bounded ICP model | Distinct states | Reached witnesses | Detected deliberate faults |
|---|---:|---:|---:|
| [Collection and deadlines](../verification/prices/README.md) | 1,145 | 23 | 27 |
| [Jump and fallback decisions](../verification/breaker/README.md) | 288 | 28 | 30 |
| [Physical retention and reuse](../verification/pricewindow/README.md) | 309 | 8 | 17 |
| [Anchor minutes](../verification/anchorclock/README.md) | 16 | 4 | 5 |

The modeled alarm represents the next due deadline. The live Reactor driver can wake earlier after a decision and recheck. Empty modeled call sets cover business calls. The installed traces include timer self-dispatches. The [arithmetic checks](../verification/prices/math/README.md) cover 11 obligations, 11 witnesses and 12 controls, plus 1,871 primary sets, 221 anchor conversions and 72 band comparisons. An [earlier comparison](../reference/ORACLE.md) found 29 differences of one E8 atom between the prototype and the integer simulator on 518 sets. Ten passed the quality gate. The ledger exchange uses exact arithmetic and floors at publication. Identical floating-point behavior at every boundary is outside this check.

The [direct comparison](../verification/marks/compare.py) replayed those same 518 inputs against the ledger exchange’s price helper and the pinned Motoko modules in configured slot order. All six remaining fields matched, including quality. The 29 price differences matched by case number, direction and eligibility. Any new mismatch fails the check. These fixtures compare aggregation after parsing. They do not exercise upstream HTTP decoding.

The [price rollback experiment](marks-price-traps.json) used a disposable image. Three [injected traps](../verification/price-trap.mjs) interrupted a quorum decision, explicit timeout resolution and a membership rotation after their proposed changes. Each left the earlier samples, marks, two customer accounts and five ledger histories intact. After KEEP into the clean rebuild one new primary, one fallback and one epoch rotation committed. Repeating the operations caused no second change. A control on the exact candidate reached the same final state. The timeout trap was in an explicit update with scheduling paused. The experiment did not trap inside a Reactor timer callback. The [six paired swap rollback checks](marks-rollback.json) remain separate.

The [next staging model](../verification/staging/README.md) checked 193 states across 41 schedules with 19 witnesses and 32 deliberate fault controls. The model covers two buyers, priority at the same clock reading, cancellation and pending holds through a trap and KEEP. It assumes accepted market inputs. It does not demonstrate sell-side staging or execution on this Wasm. Six [reserve arithmetic checks](../verification/staging/holds.py) include both fee directions and the protected journal budget, with 1,282 native comparisons against the existing order arithmetic.

## Scope of the local run

The [release record](marks-release.json) binds 276 local application files in the [source archive](marks-sources.tar.gz) and 169 verification inputs. It records 162 native tests, 91 client and harness checks, 70 installed scenarios including 17 upgrade scenarios, and 15 workload runs. [Retained observations](marks-cases.json) and [raw receipts](marks-evidence.tar.gz) refer to that installation suite. The instrumented rollback experiments are separate.

The exchange design run checked 7 groups with 83 reachable witnesses and 66 deliberate fault controls. The verifier checked 25 supplemental model results and replayed 14 recovery traces in native Rust. The settlement workflow explored 31,552 states and remains conditional on 11 assumptions. The implementation proof remains unresolved.

The [sustained spot run](marks-workload.json) used 12 customers and up to 6 outstanding requests. It completed 1,152 updates and 576 fills in 3.374 seconds with no refusals or timeouts. Host throughput averaged 341.4 updates per second. Median latency was 14.3 ms and the 95th percentile was 18.2 ms. These are PocketIC timings on a shared host. They do not predict subnet capacity or safety under continuous demand.

The [review register](../PARITY.md) records 17 of 106 cases verified locally. The strict gate rejects the remaining 72 partial and 17 open cases. The exchange retains limits of 16 customers, 48 ordinary transfer slots, 128 working orders and a 65,536-record journal. Public login, real asset profiles and source authority, unmatched receipt recovery, operating controls and end-to-end equivalence remain unresolved. Funded staging, margin, liquidity pools, insurance, Earn, seasons, archive and assistant journeys lack full custody coverage.

## Reproduce locally

Use the [local setup](../exchange/README.md), pinned SDK and CLI 0.1.5, cached ledger fixtures, PocketIC, Chromium, TLC, Z3 and the [pinned Motoko compiler and core package](../reference/README.md). The arithmetic checks also use the local Rust 1.91.1 toolchain. Substitute output directories printed by each step for the shell variables. The last command intentionally exits 1 while incomplete cases remain.

```bash
manifest=artifacts/marks/exchange.manifest.json
python3 -B reference/run.py --offline
bash multidex/verification/check.sh --check
bash exchange/check.sh "$manifest"
bash verification/paths.sh "$manifest"
python3 -B verification/record.py "$rehearsal" "$additional" "$additional/cases.json"
python3 -B verification/marks/rollback.py --check
python3 -B verification/marks/price_rollback.py --check
bash verification/check.sh "$core_run" "$rehearsal/design" "$rehearsal" --measure "$additional"
python3 -B verification/receipts.py results/marks-release.json results/marks-evidence.tar.gz
node verification/marks/desk.mjs
python3 -B verification/staging/check.py "$additional/staging" --check
python3 -B verification/staging/holds.py
python3 -B coverage/check.py --require-verified
```
