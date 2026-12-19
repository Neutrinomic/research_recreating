# Direct swaps on the local ICRC exchange

**Local test build only.** [The desk](../exchange/client/README.md#direct-swaps-with-ckusdc) lets a customer spend ckUSDC or sell ckBTC, ckETH, ICP or ckSOL. All five assets use generic ICRC ledgers and valueless test balances in PocketIC. The local identity selector and private display names do not authenticate a public customer. The [release decision](../PARITY.md) remains on hold.

## What customers approved and what settled

[The planner](../exchange/src/spot/route/direct.rs) walks eligible makers in price-time order. A buy is capped by the authorized cash debit including fees. An exact buy fixes a base target using the price cap. A partial buy spends against actual prices, rounding the final slice down. An exact sale must sell every authorized token atom. A partial sale requires its own consent. Both sales require the approved minimum **after** fees. The desk checks every proposed fill against the price bound and the gross, fee and output totals.

| Test on the installed image | Observation |
|---|---|
| [Eight directions and both execution modes](../verification/direct-swaps.mjs) | 23 settled and 37 ended without trading. The latter included 13 depth, 16 minimum, four self-cross and four dust outcomes. Five additional requests failed admission. All 60 final outcomes replayed unchanged. The counterparties agreed on 53 fills and 4,360,648 ckUSDC fee atoms. All five ledger histories stayed unchanged during trading. |
| [Second tab, repricing and lost reply](../verification/direct-view.mjs) | A new hold took 1.001 ckUSDC after the desk refreshed. Review correctly projected 90.991 free, then 91.992 on a fresh quote after cancellation. A lost success was recovered by key. A withdrawn bid and a replacement bid one atom short both left the sale unexecuted. Chromium checked 320 and 1,280 pixel widths, receipt ownership and the activity export. |
| [Touch screen and explicit partial sale](../verification/direct-partial.mjs) | At 360 pixels a buy exceeding spendable cash by one atom stopped before quoting. A 10.01 ckUSDC hold stayed intact. Lowering the minimum from 2.497501 to 2.497500 required fresh consent. The seller received 2.4975 ckUSDC for 0.25 ICP. My orders showed 0.75 ICP remaining, zero reserved and “Partially sold · remainder free”. |
| [Budget and expiry boundaries](../verification/direct-edge.mjs) | Spending all 1,251 quote atoms ended the walk before the buyer's own ask. A one-atom maker tail too small to trade was cancelled and three reserved quote atoms released. Shortening a disconnect timer to five seconds survived replay and refusal. Expiry at equality and idle Reactor service both released due funds. |
| [Changed image and restart](../verification/keep-direct.mjs) | Upgrading from [profiles](PROFILES.md) retained the owners, a partial ask, a payout lock and 124 archived orders. A budget buy and a killed sale survived compaction to 250 archived orders and restart. Replay after expiry did not trade again. A new sale filled and the old payout posted once. |

### Two buys with identical budgets

The [upstream arithmetic examples](../verification/direct/amounts.test.mjs) use a 1,000 cash budget, 6.25 cap and a first ask of 50 ICP at 5. The installed scenarios use 100 times the price and one hundredth the size to fit the test wallets. They check actual atoms independently of the preview. Native rounding changes the final few atoms.

| Mode | Installed asks in ICP at ckUSDC prices | ICP received | ckUSDC spent with fee | ckUSDC left |
|---|---|---:|---:|---:|
| Partial allowed | 0.5 at 500, then 2 at 508 | 1.97441141 | 999.999996 | 0.000004 |
| Exact at a 625 cap | 0.5 at 500, then 1.5 at 600 | 1.59840159 | 909.949994 | 90.050006 |

The exact purchase leaves price improvement as cash. Increasing its quantity would change the target after review. For a partial purchase the final double floor can leave affordable atoms unspent. Neither mode can borrow against an open order or withdrawal.

## Accounting and cost

[Root v5](../exchange/src/root/memory/v5.rs) retains [venue v4](../exchange/src/venue/memory/v4.rs). The [Rechain reducer](../exchange/src/venue/reducer.rs) commits the original terms, terminal ticket, accounting, fills and private receipt together. A key replay checks the original decision before current depth and expiry. A changed payload cannot reuse it. A quote returns the maker slices without their identities and free balances from the same projected state. A committed receipt points to permanent execution IDs. [Export](../exchange/test/snapshots.mjs) checks caller, revision and execution totals across pages. Private data is scoped to the canister caller in this local setting.

The [cost fixture](../verification/direct-cost.mjs) measured these entry points and all resulting timer work on one local install. Three fills charged 150,000 quote fee atoms. The histories of the two test ledgers stayed unchanged. No row below sent a call.

| Operation | IC instructions |
|---|---:|
| Quote two fills | 727,639 |
| Buy | 1,831,966 |
| Recover by key | 338,573 |
| Kill | 1,822,173 |
| Sell | 1,826,586 |
| Replay | 817,855 |
| Read one page | 553,635 |

The [earlier image](direct-timer-before.json) eagerly woke the order timer after each of the three fresh decisions. Those seven operations cost 14,990,760 instructions and sent three self-calls. The current image uses the existing alarm and rechecks the deadline when it fires. The total fell to **7,918,427 instructions with zero sends**, including per-fill previews and the balance fields. These are local measurements of two builds. A separately due expiry can still require timer service.

## Evidence and limits

* [DirectSafety](../verification/direct/README.md) explored 139 bounded states, reached 33 witnesses and caught 31 deliberate faults with the ICP clock, ingress, commit and Rechain models. [Integer checks](../verification/direct/math/README.md) passed 22 proof obligations, 28 satisfiable examples and 15 fault controls. The main run instrumented a [paired swap](../verification/route-trap.mjs). An additional [direct rollback run](../verification/direct/README.md#installed-rollback-supplement) tested four interruption points on a full book and clean retry after KEEP. Its [two receipts](direct-rollback.json) are separate from the 78 retained main reports. Only the disposable baseline had trap hooks. The unmodified release passed the same full-book sale as a control.
* The [proposed paired minimum](../verification/netminimum/README.md) has its own 118-state IC model, 35 witnesses and 30 fault controls. [Rust and Python](../verification/netminimum/math/README.md) agreed on 17,988 reference vectors, including 4,118 cases where both products exceeded u128. These checks cover selected executable plans and an isolated arithmetic implementation. Partial paired execution and optimal sizing remain open. The installed paired route requires both legs to fill exactly.
* The [local contract](../MULTIDEX.md#direct-swap-with-ckusdc) requires fresh consent to reduce the input. It prices immediate executions on funded books against explicit bounds. The legacy oracle anchor, automatic clamping, parked limits, order staging and tiered fees have separate requirements. D-21 verification applies to this custody contract.

## Build and workload

[The manifest](../exchange/artifacts/direct/exchange.manifest.json) identifies Wasm `100ca721a85063821fac3eb44c7ccd83467179f1e70d9d916bc032a0e0bf8886`. The [release record](direct-release.json) binds [the 256 application inputs](direct-sources.tar.gz), 113 verification files and [the 78 retained reports and receipts](direct-evidence.tar.gz). The wire check confirmed 46 unchanged methods from the previous release, three new queries and one new update. The [34 reviewed observations](direct-cases.json) match this exact run.

* 130 native Rust tests, 64 client and harness tests, three direct arithmetic examples, six operator tests and 14 coverage tests passed. The installed suite passed 42 fresh installs and 15 KEEP rehearsals. The two trap comparisons used separate installations.
* Seven custody IC design checks reached 83 witnesses and detected 66 deliberate faults. Fourteen [recovery traces](../verification/traces/README.md) produced 86 checked Rust observations. The settlement proof covered 31,552 application states with **11 open assumptions**. General implementation correspondence remains unresolved.
* The [workload](direct-workload.json) used 12 short trials, one sustained trial and two traced installations. With six requests outstanding, the sustained trial handled 1,152 orders and 576 fills across 12 customers without refusal, timeout or pending work at the end. All five ledgers reconciled. The local submit, tick and decode loop averaged **371.2 order updates per second** over 3.10 seconds. Median latency was 13.22 ms and p95 was 16.03 ms. The exchange balance change averaged 12.43 million cycles per order. The clock stayed fixed. These host timings describe ordinary orders. They cannot establish production capacity, direct swap throughput or subnet latency.
* A sampled ordinary pull or withdrawal sent one ledger message and one timer self-dispatch. Approvals, audits, receipt lookups and recovery have their own costs.

The strict check still fails for **95 of 106** cases. The local image has 16 customer seats, 48 ordinary transfer slots, 128 working order slots and a 65,536-record journal. A fully live book can block a new swap. Real authentication, independent reconciliation, unassigned payments, archive and capacity guarantees, ledger-specific compatibility and disaster recovery remain open. Margin, LP, insurance, Earn, oracle, competition and assistant journeys lack complete ledger-backed implementations.

## Reproduce locally

Follow the [setup instructions](../exchange/README.md) with the pinned CLI and SDK 0.1.5, cached ledger fixtures, local PocketIC, Chromium, TLC and Z3. The separate paired arithmetic fixture also needs Rust 1.91.1 installed locally. Use the actual directories printed by the corresponding scripts for `core_run`, `rehearsal` and `additional`. Fresh runs use new keys, timestamps and names. The last command intentionally reports incomplete coverage.

```bash
manifest=artifacts/direct/exchange.manifest.json
bash multidex/verification/check.sh --check
bash exchange/check.sh "$manifest"
bash verification/paths.sh "$manifest"
python3 -B verification/record.py "$rehearsal" "$additional" "$additional/cases.json"
bash verification/check.sh "$core_run" "$rehearsal/design" "$rehearsal" --measure "$additional"
python3 -B verification/receipts.py results/direct-release.json results/direct-evidence.tar.gz
python3 -B verification/direct/rollback.py --check results/direct-rollback.json
python3 -B verification/direct/rollback.py
python3 -B coverage/check.py --require-verified
```
