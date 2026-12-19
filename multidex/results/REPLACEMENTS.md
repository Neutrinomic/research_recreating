# Recovering an order replacement on local ICP

**Public release remains on hold.** The [v12 installation](../exchange/artifacts/replacements/exchange.manifest.json) uses PocketIC test principals and five valueless ICRC ledger instances. Its Wasm digest is `69d57c17326a6efe5940ec40dccaa2eb17f1bd5f373e9f7189a316999cee2345`. The [prior build](POOLS.md) supplies the direct migration case. All 81 prior methods retain their Wire contracts. The new owner-only `replacement_receipt` query takes the proposed successor key.

## What changes for a customer

A replacement can cancel the old bid and fail to place the new one. Alice has 4.99 ckUSDC free and 10.01 held. The replacement needs 20.02. Cancelling leaves 15 free. The successor is refused for insufficient funds. Even if Alice returns 15 from a pool, the same request still reports the cancelled parent and refused successor. The 0.501 reserved for a payout stays locked. Placing again requires a fresh key and approval.

The [desk](../exchange/client/replacement.mjs) verifies saved terms against the private decision and order tickets. An empty lookup after reply loss stays unresolved. Closing a review ends its authority immediately, and a delayed close cannot erase the next review. [Keyboard regression](../verification/enter-overlap.mjs) covers both cases.

## Evidence for R-10

| Check | Observation |
|---|---|
| [Trading and fairness](../verification/replace-trade.mjs) | Six orderings of two replacement requests and a return of pool cash produced four placements and two refusals. An unadmitted request later became order 4. Price-time priority starts afresh. |
| [Browser restart](../verification/replace-browser.mjs) | Two approvals, two deliberately lost replies and exactly two writes. A mismatched read left the action pending. The desk recovered both outcomes and retained the other owner's payout lock. |
| [KEEP with the prior build](../verification/keep-replacements.mjs) | A new and a repeated installation preserved both outcomes and a partial fill. The previously busy order became ID 133. One 0.5 ckUSDC payout reconciled with all five ledgers. A legacy cancellation stayed unknown. |
| [Atomicity controls](replacements-replace-traps.json) | A disposable instrumented build exercised seven interruptions during projection, delivery, archival and publication. After recovery the two retained decisions, 25 ckUSDC in a pool and the 0.501 payout lock agreed with the uninterrupted run. All five ledgers reconciled. |
| [Changed rule](replacements-rule.json) | A compiler-matched pair retained rule 1 success and refusal code 6 across a tick change. Rule 2 refused a fresh price of 5 with code 5 and accepted 6. Both clients agreed after another upgrade. |
| [Installation controls](../verification/replacements/rule.py) | The actual release completed two same-image upgrades. Direct upgrades from it to the two scratch images failed compiler compatibility checks and preserved original state. Only the matched pair exercised the changed tick. |

[Action 41](../exchange/src/venue/replacement.rs) projects both substeps. It publishes the decision, funds, maker lease and reserve state in one Rechain revision. Busy admission preserves the key. An admitted placement refusal consumes it. Rebind checks journal inputs, ticket links and independent outcome counts. Counts detect individual missing or recoded rows. They cannot establish an independent reconstruction of every historical result.

## Cost of retaining decisions

[The measured sequence](../verification/replace-cost.mjs) covered two owners, 128 placed successors, 128 refused successors, 252 archived orders, two book compactions and 256 retained decisions. Each owner ended with 25 ckUSDC free, 4.004 held and 0.501 locked. Aggregate cash backing was 59.01 ckUSDC. All five ledger histories stayed unchanged.

| Operation | Executions | Instructions in total |
|---|---:|---:|
| Placement without compaction | 126 | 349,662,024 |
| Placement with compaction | 2 | 7,424,399 |
| Cancellation with refusal | 128 | 355,187,344 |
| Exact replay | 16 | 10,840,874 |
| Changed terms | 16 | 10,840,874 |
| Preflight refusal | 16 | 15,184,170 |
| Receipt hit or miss | 32 | 20,055,292 |
| **Total** | **336** | **769,194,977** |

The 304 updates and 32 cold queries produced zero sends, timer sets or subsequent dispatches within the measured windows. The [timer condition](../verification/replacementwake/README.md) applies when the successor has no expiry and there are no waiting stages. Old alarms reread live deadlines. Timed instructions and waiting stages can still need timer work.

[The comparison](../verification/replacements/prior.py) checks matching outcomes, principal scopes and Wire encodings against a [retained pre-optimization run](../verification/replacements/before-wake.json.gz). For the same 336 requests, the original build executed 1,104 messages including 256 internal sends and their timer work. The updated image executed 336. Neither made an external call. Instructions fell from 1,353,520,097 to 769,194,977 (43.17%) and the summed canister cycle delta fell from 8,581,901,610 to 3,490,563,370 (59.33%) in these windows. The builds also differ in the browser close handler and a native timer test.

Page access accounted for about 89% of the instruction cost of ordinary success and refusal. The last eight ordinary placements cost 24,117,831 instructions versus 19,417,993 for the first eight. Further capacity work should measure long histories, upgrade scanning, and the cost of copying the working state. These local instruction counts cannot predict subnet throughput.

## Boundaries

The [ICP design check](../verification/replacementic/summary.json) visited 268 distinct states, with 22 witnesses and 29 deliberate fault controls. [Nine timing checks](../verification/replacementwake/summary.json) require a working scheduler registration and monotonic time. The settlement proof remains conditional. There is no unconditional model-to-Wasm proof.

The [original staged replacement flow](../verification/stagedreplace/REFERENCE.md) remains open. This build replaces resting orders, including remainders after release. It can match a successor immediately. It cannot replace a waiting instruction. The [separate design model](../verification/stagedreplace/model/README.md) considers normal waiting limits. It checks release eligibility, queue priority and removing the cancelled entry before inserting a successor into a full queue. The historical refusal gap, recovery without local browser state, test-only sign-in and finite journal also limit use.

See [the customer contract](../verification/replacements/API.md), [local review commands](../verification/replacements/README.md) and [full parity register](../PARITY.md).

## Local release record

The [retained record](replacements-release.json) links 322 [application inputs](replacements-sources.tar.gz), 446 verification inputs and 131 [receipts and reports](replacements-evidence.tar.gz). The [case inventory](replacements-cases.json) retains 88 scenario reports. Counts overlap across evidence groups.

* 231 Rust tests, 178 JavaScript tests and 53 coverage checks passed. The [installed suite](../verification/paths.sh) and the application rehearsal produced 110 passing reports including 24 KEEP scenarios. The local quota test closed 128 unused pool keys and preserved both paused returns.
* Fourteen ordered recovery witnesses replayed against native Rust with peer and rollback events supplied by the harness. The settlement model visited 31,552 states and still depends on 11 assumptions.
* The [15 workload runs](replacements-workload.json) include one local sustained run with 12 test accounts and up to six outstanding requests. It completed 1,152 updates and 576 fills in 3.36 seconds. The 95th percentile was 17.57 ms. No request was refused, timed out or left outstanding.
* The temporal disconnect search timed out during parallel checking. A separate run completed with the same model, controls and time limit. Its safety and cleanup checks each covered 6,038 states. Future runs of the local gate schedule it separately.
* The strict parity check remains red. Of 106 original and safety cases, 23 have local evidence sufficient for the reviewed scope, 66 have partial evidence and 17 remain open.

Run `python3 -B verification/replacements/review.py --current` to recheck the archived files and checkout without installing any canister.
