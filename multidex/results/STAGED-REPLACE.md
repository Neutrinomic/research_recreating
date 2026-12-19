# Replacing a waiting or resting order on local ICP

**Public release remains on hold.** The [v13 installation](../exchange/artifacts/staged-replace/exchange.manifest.json) uses PocketIC test principals and five valueless local ICRC ledgers. This is a portion of [D-06](../coverage/cases.tsv). Immediate replacement of a resting remainder remains available separately.

## What changes for a customer

Alice parked a bid and has 10.01 ckUSDC held and 4.99 free. Bo has a later bid in the same queue. If Alice can cancel and reviews a new bid requiring 11.011 including fees, the exchange parks that new bid behind Bo, with 3.989 left free. Replacing does not trade against the existing book. Only a later release can allocate a public ticket. The new order starts a new commitment and takes the approved expiry. Previously filled quantities and fees remain final.

A larger bid requiring 20.02 fails after the cancellation. Alice has 15 free, no successor, and a private receipt for refusal 6. Her pending payouts and cash in a pool stay reserved. The desk checks the same decision even if a later deposit would have covered the difference. It will not issue a fresh trade to discover what happened.

| Decision | Customer outcome |
|---|---|
| A waiting order traded before approval | The private sequence no longer authorizes a cancellation. Review a resting remainder by public ID. |
| A partial fill committed while a resting remainder was under review | Reuse only the current hold. The approval authorizes the full new quantity. |
| The order is committed, an earlier release is ready or journal capacity is protected | The proposed replacement makes no change. Independent expiry and prior activity still count. |
| The cancellation committed and placement failed | Preserve a terminal parent and a permanent refusal under the new key. |
| No receipt is visible | Keep the request unresolved. A separate withdrawal may use only free funds under a distinct key. |

The [customer guide](../verification/stagedreplace/API.md) covers each decision and the [RSX owner map](../exchange/DESIGN.md#staged-replacement-decisions) shows how the Rechain reducers share one revision. Takt remains responsible for posting external payments. Reactor drives staged expiry and release.

## What happened on the installed exchange

The [six staged replacement scenarios](staged-replace-cases.json) include three browser scenarios, funded trading, a full book and an upgrade. Each uses the same candidate image.

* **Two lost replies.** The [browser restart](../verification/stage-replace-browser.mjs) recovered two decisions from the original keys. One successor parked and one failed for insufficient funds. Changing the reviewed terms could not produce a new authorization. The five ledger histories stayed unchanged.
* **A sale during review.** [The seller](../verification/stage-replace-sell.mjs) could not approve an estimate with a fee discrepancy of one atom. The corrected review showed 0.5 ckBTC held. A fill left 0.4 before approval. Replacement reserved the full requested 0.3, leaving 0.1 free and 5.995750 ckUSDC in sale proceeds.
* **Unknown trade and paid withdrawal.** [The gateway](../verification/stage-replace-exit.mjs) lost the trade before dispatch. Three empty reads left the request unresolved. An independent withdrawal used 5 free ckUSDC. After a second lost reply and restart, the ledger showed one payment of 4.999 and a 0.001 fee. The original 10.01 remained held.
* **Changed image and second upgrade.** [KEEP](../verification/keep-stage-replace.mjs) carried two v12 immediate replacement receipts and a partial fill into v13. A second upgrade restored the wake-up for expiry. Bo retained priority and Alice's refusal remained final even after a pool return made more funds available. The final payout reconciled across five ledgers.

[Seven forced interruptions](staged-replace-restage-traps.json) covered planning, compaction, reservation, recording, refused placement and reply delivery in a disposable instrumented image. Each interruption rolled back. The unmodified image reached the same final balances and queue after recovery. [The separate rule-change test](staged-replace-rule.json) applies to immediate replacement only.

## Keyboard and speech

J-10 covers the ordinary trade and cancellation route. An earlier draft displayed “Resting” once but sent the text to assistive software a second time when the customer closed a dialog. The desk now keeps the last receipt readable as static text and restores live announcements on the next change.

[Three new installations](staged-replace-accessibility.json) each ran [a private AT-SPI client](../verification/accessibility/README.md) with Chromium 142, a 320 × 568 CSS pixel window, forced colors and eSpeak NG. Tab reached the market, side, inputs and review controls. The customer reviewed the fee, placed a bid, dismissed a cancellation and then confirmed it. The listener synthesized each outcome exactly once. An automatic warning expiry between two control messages produced no speech. The test rendered audio in memory. It does not evaluate comprehension or behavior on other screen readers.

## What was measured

The [capacity exercise](../verification/stage-replace-capacity.mjs) fills all 128 slots, then exercises a mixed queue with 64 public orders and 64 remaining waiters. It checks first, middle and last positions, one-atom shortfalls, two owners and 14 attempts beyond capacity. The 28 measured updates exclude setup, publication and audit work.

| Updates | Count | Total instructions | Peak per window | Timer sets | Local dispatches | Ledger calls |
|---|---:|---:|---:|---:|---:|---:|
| Parked | 7 | 22,337,375 | 5,132,599 | 4 | 1 | 0 |
| Cancellation only | 7 | 20,885,782 | 4,342,625 | 4 | 1 | 0 |
| Exact replay | 14 | 10,307,282 | 742,577 | 0 | 0 | 0 |

Total cost was 53,530,439 instructions. Page charges accounted for 45,760,000. The heap stayed at 481 Wasm pages within the measured windows. The [independent checker](../verification/stagedreplace/cost.py) reconstructs the queue, wallet, revision and expiry results and rejects 49 altered observations. Each owner ended with 64.064002 free, 0.501 locked and 15 pooled ckUSDC. The combined reserve was 159.130004 ckUSDC. The five ledger histories stayed unchanged.

## Local build and verification

The [local record](staged-replace-release.json) binds Wasm `c0cac23f5c4fffd94ddbc406cd402f66f9527b76616b3fec712500217fb43977` to [manifest](../exchange/artifacts/staged-replace/exchange.manifest.json) `03645db9798638c04abc0e27b2c0eaf8d09aed2bc492b46ff1624e637201d558`. The [source archive](staged-replace-sources.tar.gz) contains 338 application files. The [report bundle](staged-replace-evidence.tar.gz) contains 137 reports, including 116 installed checks and 15 workload reports. The 25 upgrade exercises cover both successful upgrades and expected rejections. Three additional speech runs are recorded [separately](staged-replace-accessibility.json).

The gate ran 250 Rust tests, 218 JavaScript tests and 63 coverage tests. All 82 earlier Wire methods retained their signatures. The client can additionally submit `replace_with_stage` and look up its private `stage_replacement` receipt. Ten rollback suites exercised 61 interruption points. The settlement check visited 31,552 states and remains conditional on 11 assumptions. Fourteen recovery witnesses were replayed against native code using supplied peer events and rollback behavior.

The [sustained workload](staged-replace-workload.json) used 12 local customers and at most six simultaneous requests. It completed 1,152 ordinary order updates with 576 fills, no refusals, no timeouts and no outstanding work. The harness measured 367.1 updates per second, 15.94 ms at the 95th percentile and 12,738,280 cycles per update. The sampled order operations made zero external calls. A sampled payment used one ledger call and one timer dispatch. These are PocketIC timings on one host. The separate 28-update measurement above covers staged replacement. Neither test establishes a production subnet rate.

The [offline checker](../verification/stagedreplace/review.py) verifies the archived application, report digests and evidence identities. The [parity register](../PARITY.md) records 24 locally verified cases, 65 partial and 17 open. Public funds remain outside this build's scope.

## Evidence and limits

| Bounded ICP design check | Distinct states | Witnesses | Deliberate faults detected |
|---|---:|---:|---:|
| [Cancel and park](../verification/stagedreplace/model/README.md) | 84 | 20 | 30 |
| [Waiting sequence and public ID](../verification/stagedreplace/phase/README.md) | 108 | 21 | 33 |
| [Unresolved trade and independent withdrawal](../verification/stagedreplace/exit/README.md) | 74 | 9 | 20 |

The [bounded queue enumeration](../verification/stagedreplace/model/slots.py) and [Rust test on Store maps](../exchange/src/venue/tests/queue_projection.rs) each check every parent position at lengths 1 through 128 with and without a successor, giving 16,512 cases each. [Sale bounds](../verification/sellbounds/README.md) distinguish the taker fee on release from later maker fees. The canister checks a released ticket against its original receipt before cancelling it by staged replacement.

The [reference exchange](../verification/stagedreplace/REFERENCE.md) has different staging, cancellation and order expiry policies. The local path still lacks a [mark-based admission band](../verification/priceadmission/REFERENCE.md), pending post-only instructions, staged cross-swaps and financed trading. A pending instruction with no decision can remain unresolved. The local test gateway cannot recreate missing consent from an empty receipt. The journal and customer capacity are finite, and rebinding a nonempty replacement index scans history.

These checks do not establish equivalence between the Rust program and the models. The [parity register](../PARITY.md) tracks the unresolved requirements. For repeatable local checks, use [the review guide](../verification/stagedreplace/README.md).
