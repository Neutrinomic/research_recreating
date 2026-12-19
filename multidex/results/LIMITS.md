# Funded staged limits on PocketIC

**Archived v9 build.** The [current single-order cancellation build](HANDLES.md) adds one method and keeps the v9 memory layout.

**Local testing only.** The [v9 image](../exchange/artifacts/limits/exchange.manifest.json) uses five independent ICRC ledgers with disposable test principals. The symbols ckUSDC, ckBTC, ckETH, ICP and ckSOL identify local fixtures. There was no mainnet traffic or use of public funds.

## What happens to a partially filled order

A customer can still submit a regular order immediately. When waiting for a later price round, the default is fill-or-kill. Choose the [staged limit](../verification/stagerest/API.md) to allow partial execution. Review the maximum hold, fees and original deadline. A waiting order can trade within three seconds. While it is still waiting, cancellation is blocked for the first three seconds and during a later active round. Once the order enters the public book, the remainder can be cancelled immediately or continue trading until the original deadline.

To reproduce the [worked trade](../verification/limit-trade.mjs), complete the [local setup](../exchange/client/README.md#start) up to the launcher step. Skip `node test/desk.mjs`, which would start a separate installation. Start the staged desk from the repository root.

```bash
POCKET_IC_BIN="$(command -v pocket-ic)" node operations/staged-desk.mjs --artifact exchange/artifacts/limits/exchange.manifest.json
```

1. On the printed loopback address, select Bo, deposit one test ckBTC and place a regular limit sale of one at 100 ckUSDC.
2. Select Alice and deposit 250 test ckUSDC. Open **Wait for the next price round**, refresh and choose a staged limit buy for two ckBTC at 101. Choose a 15-second deadline. Review and confirm promptly.
3. Refresh after four seconds and before the deadline. The launcher supplies a new test round on the next interaction. Check the fill, the remaining buy order and the hold. A late refresh can expire the instruction before it trades.
4. Cancel the remaining unit using the original key. A cancellation after another sale can return less than the amount shown at review. Check the final receipt. Use the same key and identity to recover a missing reply.

| Alice's position | Free ckUSDC | Held ckUSDC | ckBTC | Cumulative fees paid in ckUSDC |
|---|---:|---:|---:|---:|
| Waiting | 47.798 | 202.202 | 0 | 0 |
| First unit bought at 100 | 48.799 | 101.101 | 1 | 0.100 |
| Remainder cancelled or expired | 149.900 | 0 | 1 | 0.100 |
| Alternative ending with another sale at 101 | 48.8495 | 0 | 2 | 0.1505 |

The first seller receives 99.95. The price report controls timing only. The automated test uses a mark of 93 and the manual launcher uses 60,000. Both execute at the maker price of 100. Alice earns maker pricing on a second fill at 101. The second seller receives 100.899. Vault and treasury each receive 0.075 on the first fill and a further 0.07575 on the second.

## Evidence and limits

- [Eleven schedules](../verification/limit-trade.mjs) checked the older, equal and strictly newer dispatches, both key-based cancellation methods, the bulk cancellation watermark, disconnect, late cleanup and both orderings of a competing sale and cancellation. The last six schedules tested one nanosecond before, exactly at and one nanosecond after expiry.
- [All eight directions](../verification/limit-priority.mjs) covered a mixture of FOK and limit instructions. A maker that rested during the private wait kept earlier public priority. The eight trials checked 40 fills, self-cross prevention, replacement conflicts, slot reuse and permanent IDs.
- The [browser scenario](../verification/limit-view.mjs) used two owners with the same numeric key, lost an acceptance and a cancellation reply, and checked five history exports. An additional half-unit sale reduced the hold to 50.5505. Closing the rest left 99.37475 ckUSDC and 1.5 ckBTC. A [regression test](../exchange/client/staging-gateway.test.mjs) checks that decoded records with different JavaScript prototypes compare by value and that changing a single fee atom prevents export.
- [Six fault controls](limits-decision-traps.json) interrupted tentative release, archiving, book changes, receipt changes, the Rechain listener and the return before reply. The original balances, outstanding reserve, maker, order IDs and journal tip survived each interruption. A retry after KEEP retired 127 orders, committed one fill, retained the residual hold and allowed one cancellation. The controls use temporary instrumented images. The clean image reproduced the expected final balances.
- [Native tests](../exchange/src/venue/tests/stages.rs) replayed the recorded bytes, preserved a released remainder across pause and price reset, and injected a synthetic near-ceiling balance. A second slice hitting the credit ceiling discarded the entire tentative trade. That ceiling is above the maximum deposits possible on the local fixture.

The v9 [root](../exchange/src/root/memory/v9.rs) binds [venue v7](../exchange/src/venue/memory/v7.rs). The upgrade preserves all 66 v8 Wire methods and adds one update and three queries. A waiting FOK retains its policy. Older desks reject unfamiliar limit codes on mixed pages. Switch to the v9 desk before using staged limits.

The [ICP design](../verification/stagerest/README.md) reached 243 states across 51 schedules, 30 witnesses and 42 deliberate faults. The [budget checks](../verification/stagerest/budget.py) cover all mixes of FOK and staged limits, including the case where every release leaves a public remainder. Five arithmetic obligations, boundary witnesses and fault controls passed. At most 925 of the 1,024 protected records are needed under these bounds. Native tests exercise every count of waiting limits from zero to 128. These checks assume the configured limits and journal retention policy.

## Capacity and call costs

The [capacity test](../verification/limit-capacity.mjs) reserved 129.40928 ckUSDC in 128 pending bids, rejected one more and released every bid to the public book. Just before expiry all 128 were active. The timer expired all of them at the deadline and returned the entire hold. Replaying the first and last requests preserved every closed receipt. All five ledger histories and reserves reconciled.

| Local action | Instructions |
|---|---:|
| Admit 128 pending limits | 283,648,316 |
| Refuse the 129th | 1,082,611 |
| Start the round and accept the first four reports | 7,147,891 |
| Accept the final report and release 128 tickets | 49,185,624 |
| Read 32 receipts and their linked orders | 1,938,930 |
| Expire all 128 | 3,808,135 |
| Replay two requests | 2,122,100 |

The measured windows include six Reactor timer self-dispatches. No trading step called a ledger. The peak dirty memory was 15 heap pages and zero stable pages at 65,536 bytes each. The fixture runs in PocketIC. Instruction counts include any timer work during each window. They establish neither subnet throughput nor latency guarantees.

The separate [sustained spot run](limits-workload.json) used 12 customers with up to six requests in flight. All 1,152 updates completed with 576 fills, zero refusals and zero timeouts. PocketIC took 3.459 seconds on this host, or 333.1 updates per second. Median latency was 14.8 ms and the 95th percentile was 18.6 ms. These timings include local submission, ticking and polling. The 128-limit capacity test above measured a different workload.

## What was verified

The [local release](limits-release.json) binds the Wasm to [291 source inputs](limits-sources.tar.gz) and the [reviewed case results](limits-cases.json). The run passed 179 Rust and 107 client tests. It includes 84 installed reports, of which 19 cover KEEP upgrades, and 15 workload reports. All 105 digests in the [saved receipts](limits-evidence.tar.gz) matched. The sampled trading methods made no outbound calls. An ordinary payment used one ledger call and one timer dispatch.

The [upgrade rehearsal](../verification/keep-limits.mjs) preserved a funded FOK and a locked payout across the change from v8. The FOK closed unfilled. A second KEEP preserved the payout, a partially filled bid and two waiting limits. One waiting limit expired and the other sold half a unit at 101. Cancellation released exactly 50.5505 ckUSDC. Two book compactions preserved the receipts and all five ledger histories.

The seven IC model groups reached 83 witnesses and detected 66 deliberate faults. The gate also checked 27 supplementary groups and replayed 14 witnesses in Rust. The settlement model visited 31,552 states. Its result is conditional on 11 assumptions. Equivalence between the full implementation and the models remains unproven.

## Release decision

**Hold.** The [register](../PARITY.md) records 22 verified, 67 partial and 17 open cases. The exchange retains 16 member slots, 48 ordinary transfer slots, 128 working order slots and a 65,536-entry journal. One member can occupy every trading slot. A local publisher can delay execution. The identity selector is for trusted local testing. It does not authenticate a customer. Unassigned deposits, operational capacity, identity, recovery and asset governance still need work. Margin, LP, insurance, Earn, seasons, archive and assistant journeys lack full custody coverage.

One practical gap is cancelling a single released order by public ID. The original owner key targets only the intended order. A public **watermark** can cancel other orders too. The [T-03 design](../verification/orderhandles/INTEGRATION.md) and its [ICP model](../verification/orderhandles/README.md) keep these handles separate. The separate design check reached 140 states across 30 schedules, with 21 witnesses and 21 deliberate faults. That new method is absent from the v9 image.

## Validate the archived build

Run `python3 -B verification/release.py --check-limits-baseline` and `python3 -B verification/receipts.py results/limits-release.json results/limits-evidence.tar.gz` from the repository root. The [newer procedure](HANDLES.md#reproduce-locally) uses this image as the starting point for the changed-image upgrade.

## Original v9 procedure

These commands describe the v9 checkout. The current combined check requires the newer cancellation method.

Use the [pinned cache and toolchain](../exchange/README.md) with the [local source checkout](../reference/README.md). Run from the repository root. Set the three directory variables to the respective new run directories. The two exchange runners print their output paths. The combined check reruns the supplementary models before measuring workload.

```bash
export POCKET_IC_BIN="$(command -v pocket-ic)"
export TLC_JAR="$PWD/multidex/target/tools/tla2tools.jar"
export CARGO_NET_OFFLINE=true
manifest=artifacts/limits/exchange.manifest.json
python3 -B reference/run.py --offline
bash multidex/verification/check.sh --check
bash exchange/check.sh "$manifest"
bash verification/paths.sh "$manifest"
python3 -B verification/record.py "$rehearsal" "$additional" "$additional/cases.json"
python3 -B verification/limits/rollback.py --check
python3 -B verification/limits/price_rollback.py --check
python3 -B verification/limits/stage_rollback.py --check
python3 -B verification/limits/decision_rollback.py --check
python3 -B verification/stagerest/budget.py
bash verification/check.sh "$core_run" "$rehearsal/design" "$rehearsal" --measure "$additional"
python3 -B verification/receipts.py results/limits-release.json results/limits-evidence.tar.gz
python3 -B coverage/check.py --require-verified
```

The four rollback commands above validate saved controls. Omit `--check` to rebuild disposable trap images in a separate copy of the workspace. A new measurement has its own wall times and request keys. The strict parity check must still fail while incomplete cases remain.
