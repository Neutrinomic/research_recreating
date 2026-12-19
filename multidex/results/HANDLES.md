# Cancel one released limit by order ID

**Local testing only.** This [exchange image](../exchange/artifacts/handles/exchange.manifest.json) uses the same v9 memory as the [staged limit build](LIMITS.md). It adds one Wire update, `cancel_released(order_id)`. The 70 earlier methods keep their signatures. All accounts and five ICRC ledgers are disposable PocketIC fixtures. No public assets or accounts were used.

## Customer walkthrough

1. Use the [local desk setup](../exchange/client/README.md#start) up to the launcher. From the repository root, start the staged desk with the command below. Use only its printed loopback address.
2. Follow the [worked partial fill](LIMITS.md#what-happens-to-a-partially-filled-order) through step 3. Choose a staged **Limit** so the unfilled unit can remain in the book. Refresh after four seconds and before the original 15-second deadline.
3. Check both numbers on the linked receipt. The request key was assigned when you submitted. The public order ID appeared when the price round released your instruction. Choose **Review cancellation by order ID** to target this order alone. The dialog confirms **Cancel remainder by ID**. The first button for the original key is **Review cancellation by key**. The client setup guide abbreviates these two-step actions. A group cancellation can affect earlier orders too.
4. Review the market, side, quantity and hold. An intervening fill can reduce the amount released. If the reply is lost, check the original key on the same account. Verify the linked ID and actual wallet amounts before taking another action. Never assume that a missing order means a refund.

```bash
POCKET_IC_BIN="$(command -v pocket-ic)" node operations/staged-desk.mjs
```

## What can happen before the cancellation commits

The [trade scenario](../verification/handle-trade.mjs) uses an existing sell with **key 3** at public ID 1. A separate buy with **key 41** becomes public ID 3. Cancelling ID 3 leaves the sell alone unless its own disconnect cutoff is due. The buyer starts with 250 ckUSDC in addition to the pre-existing sell. The first unit trades at 100 and later units at 101.

| Last accepted event | Bought ckBTC | Free ckUSDC | Held for the buy | Paid by buyer in fees |
|---|---:|---:|---:|---:|
| Initial partial fill | 1 | 48.799 | 101.101 | 0.1 |
| Cancel or expire that remainder | 1 | 149.900 | 0 | 0.1 |
| Another half fills, then cancel | 1.5 | 99.37475 | 0 | 0.12525 |
| Entire remainder fills first | 2 | 48.8495 | 0 | 0.1505 |
| Deadline wins before initial release | 0 | 250 | 0 | 0 |

The [83 schedules](../verification/handle-trade.mjs) cover both key methods, the ID method, a pause and publisher rotation, delayed maintenance and both execution orders around expiry, disconnect and release. Boundary cases run one nanosecond before, exactly at and one nanosecond after the cutoff. For live tickets the tests repeated both execution orders under all three cancellation methods, including after a pause, rotation and resume. Thirteen refused ID requests left an unrelated overdue order and lease untouched. A subsequent valid cancellation recorded the due sweep and the target close separately. A terminal ID retry left a further overdue order untouched.

A sale can fill the order one nanosecond before the disconnect deadline. A subsequent cancellation returns 13 for a filled ticket. The ID method checks that status before any maintenance. The original key methods run an independently due sweep first. In the deadline test the sweep closed an unrelated sell belonging to the same disconnected customer. Both paths preserved the sale and its fees. The first expanded test expected identical lease behavior and was corrected to check this distinction.

The [two-tab browser test](../verification/handle-view.mjs) used a request key of `9007199254740993`, beyond the exact integer range of a JavaScript Number. A different live bid under key 3 retained 1.001 ckUSDC. The desk discarded two stale reviews and refused to clear an unresolved cancellation with an inconsistent receipt. One cancellation attempt did not reach the exchange. A new review authorized a second attempt which committed and lost its reply. A sale after review had reduced the return from 101.101 to 50.5505. The separate withdrawal could still be recovered without a second payout.

## Why this takes one local decision

The [owner check](../exchange/src/venue/handles.rs) uses the IC caller. The [ticket resolver](../exchange/src/spot/query/handles.rs) checks only the bounded working book or indexed records under that owner. It validates the original receipt and the current hold before calling the existing cancellation action. No await separates the check and dispatch. Rechain records the same owner and request key under action 31. An already closed ticket cannot create another refund. A valid action can also drive independently due maintenance.

The [native tests](../exchange/src/venue/tests/handles.rs) use a shortened journal to exercise the very last record and compare the application after every replayed prefix. They also check admission with one slot left in the real 65,536-record budget. Inconsistent IDs, archive entries, fees, terms, ordinals and held balances were refused. The [ICP and Rechain model](../verification/orderhandles/README.md) explored 140 states across 30 schedules. It reached 21 witnesses and detected 21 deliberate faults.

The [upgrade rehearsal](../verification/keep-handles.mjs) began with the earlier staged limit image. The old client and new client observed the moving ticket, a retired limit, pending sale, active price collection and locked payout. The fifth price vote let the sale fill half a unit. One cancellation by ID 5 released the remaining 50.5505. The second KEEP retained both archives and new occupants. Retrying retired keys and IDs left replacement orders untouched. Both clients checked 254 tickets and the test reconciled five ledger histories.

[Six rollback probes](handles-cancel-traps.json) interrupted the ID lookup, projected cancellation, proposed wallet credit, installed book, Rechain listener and return before reply. Each left the journal tip, order, lease and accounts intact. A retry after KEEP released 50.5505 ckUSDC in one new record. The unrelated bid retained its 10.01 ckUSDC. The clean control also discarded the reply and confirmed both key retries and the ID retry had no further effect.

The first disposable fault image changed two inputs to the RSX memory catalog. The catalog refused that upgrade. The final probes instrumented the reducer around the unchanged wallet and book installation. This covers the before and after states of that operation. It does not interrupt individual copies within the frozen memory owner.

## Book capacity and matching

The [integer and native checks](../verification/sweepbounds/README.md) covered 15 arithmetic obligations, 15 boundary examples and 15 deliberate faults. The native harness extracted the spot matcher and packing routine and ran 128 full-book cases with 8,128 fills. The 127-fill bound is for a single incoming order or a fixed batch with no new arrivals under the stated assumptions. Scheduling fairness and larger, continuously changing books need separate evidence.

The [installed capacity scenario](../verification/handle-capacity.mjs) used two owners with identical key ranges across four markets. It admitted 128 pending limits, released all 128 and rejected four attempts to exceed capacity. Closing ID 64 allowed one more ticket. ID 65 moved into slot 64. Closing that order preserved the new ask with key 65 and ID 129. The test closed each remaining ticket individually. All five ledger histories and reserves reconciled.

| Profile window | User operations | Instructions including timers | Timer self-dispatches |
|---|---:|---:|---:|
| Stage 129 accepted orders over the run | 129 | 289,596,965 | 3 |
| Refuse excess demand | 4 | 4,378,162 | 0 |
| Start rounds and collect initial reports | 25 | 28,755,823 | 7 |
| Accept final reports and release eligible orders | 5 | 68,031,825 | 5 |
| Refuse foreign and future IDs | 4 | 1,729,946 | 0 |
| Read one page | 1 | 1,898,756 | 0 |
| Close ID 64 | 1 | 2,492,557 | 0 |
| Close moved ID 65 | 1 | 2,747,955 | 0 |
| Close the other original orders | 126 | 316,048,781 | 1 |
| Close ID 129 | 1 | 2,496,624 | 0 |
| Replay terminal IDs | 4 | 2,882,055 | 0 |
| **Total** | **301** | **721,059,449** | **16** |

The first profiling attempt expected one dispatch per timer wake. A separate trace revealed a single timer wake during publication with two internal executors and two callbacks. The final [profile checker](../verification/handles/cost.py) accounts for both sends and requires both callback records. The accepted test ran with these checks enabled. Peak dirty pages per execution were 15 heap and zero stable, with 65,536 bytes per page. No trading step sent a ledger request. Five explicit reserve audits ran outside the measured windows.

The [sustained spot workload](handles-workload.json) used 12 local customers and up to six outstanding orders. All 1,152 updates completed with 576 fills, no refusals and no timeouts. PocketIC took 3.174 seconds on this host, about 363 updates per second. The median was 13.5 ms and the 95th percentile was 16.2 ms. This includes the harness submission, tick and poll loop. It does not predict public subnet throughput, finality or latency.

## Evidence for this build

The [local release record](handles-release.json) binds the Wasm to [294 application inputs](handles-sources.tar.gz) and [65 reviewed reports](handles-cases.json). The run passed 181 Rust tests and 120 client tests. The 88 installed reports include 20 KEEP rehearsals. There are also 15 workload reports. All 109 digests in the [saved evidence](handles-evidence.tar.gz) matched. The initial 23-schedule ID check was extended to 83 and rerun before recording the final evidence. The ID capacity scenario used the corrected timer check. All recorded scenarios match the final test sources.

The seven IC model groups reached 83 witnesses and detected 66 deliberate faults. The gate checked 28 supplemental groups and replayed 14 witnesses in Rust. The settlement model visited 31,552 states. Its result remains conditional on 11 assumptions. No proof establishes equivalence between all Rust executions and those finite models.

## Release decision

**Hold.** The [register](../PARITY.md) records 22 locally verified cases, 67 partial and 17 open. T-03 remains partial. The [comparison with the original](../verification/orderhandles/TIMEOUT.md) identifies protected-liquidity rules, pool ownership, expired and unfunded makers, sweep continuation and a separate price timeout. The full public product would also require real authorization, a governed asset and price configuration, recovery of unmatched deposits, larger storage and operational limits, plus the outstanding margin, liquidity, insurance, Earn, season, archive and assistant journeys.

An independent [price-stall proposal](../verification/timeoutpolicy/README.md) explored 202 states in 48 schedules with 28 witnesses and 28 deliberate faults. It would require explicit customer consent to any longer deadline. A [replay of the original Motoko clamp](../verification/timeoutpolicy/motoko.json) found that the proposed integer price is one tick higher in 4 of 1,001 buy cases and 986 of 1,001 sell cases. It also checked two tighter limits and two zero marks. Those results describe sampled inputs. The proposal has no effect on installed trading or on the release decision.

## Reproduce locally

Use the [pinned cache](../exchange/README.md) and [original checkout](../reference/README.md). Run from the repository root. Set `core_run`, `rehearsal` and `additional` to the new directories printed by the corresponding runners. The final strict check should still exit 1.

```bash
export POCKET_IC_BIN="$(command -v pocket-ic)"
export TLC_JAR="$PWD/multidex/target/tools/tla2tools.jar"
export CARGO_NET_OFFLINE=true
manifest=artifacts/handles/exchange.manifest.json
python3 -B reference/run.py --offline
python3 -B reference/oracle.py
python3 -B verification/release.py --check-limits-baseline
bash multidex/verification/check.sh --check
bash exchange/check.sh "$manifest"
bash verification/paths.sh "$manifest"
python3 -B verification/record.py "$rehearsal" "$additional" "$additional/cases.json"
python3 -B verification/sweepbounds/check.py --check
for probe in rollback price_rollback stage_rollback decision_rollback cancel_rollback
do
  python3 -B "verification/handles/$probe.py" --check
done
bash verification/check.sh "$core_run" "$rehearsal/design" "$rehearsal" --measure "$additional"
python3 -B verification/receipts.py results/handles-release.json results/handles-evidence.tar.gz
python3 -B coverage/check.py --require-verified
```

The five rollback commands validate retained controls. To reproduce the instrumented controls, use a separate disposable workspace and omit `--check`. The combined check reruns the [ID model](../verification/orderhandles/README.md) and other build checks. The price-stall proposal has [its own commands](../verification/timeoutpolicy/README.md#reproduce-locally). It is outside the build checks.
