# Set aside and recover pool cash

**Local testing only. Public release remains on hold.** The exchange on PocketIC uses test identities and five independent test ledgers. A pool can hold ckUSDC already credited to its owner. No transaction authorizes borrowing, financed trading or a liquidation. A subscription to a lending vault would require its own separate consent.

## What the customer sees

Choose a test account with an existing balance, create a pool, review the name and mode, then confirm. Check the assigned ID. Decide separately how much to set aside. A customer starting with 250 available who transfers 50 should see **200 available and 50 in that pool**. A bid hold and a pending payout remain separate.

After a lost reply, check the exact key. An empty lookup leaves the outcome open. Review closure if the instruction should no longer execute. If it already committed, the result is the original receipt. Otherwise the key is permanently closed. A new review can return the cash to the exchange wallet. An external payout still requires a separate instruction and a ledger fee. See the [API and limits](../verification/pools/API.md) and [desk guide](../exchange/client/README.md#set-aside-cash-in-a-pool).

## Installed behavior

| Local check | Observed outcome |
|---|---|
| [Ownership and reserves](../verification/pool-trade.mjs) | 545 submissions covered competing wallet and pool uses, two ID orders, a one-atom remainder, 11 conflicting keys and 13 invalid names. A one-atom reserve shortfall prevented repair until the balance was restored. The final payout credited 249.999001 ckUSDC. All five ledgers reconciled. |
| [Lost funding reply](../verification/pool-browser.mjs) | A new pool missing from a cached list could not redirect funding to a previous pool. A restart recovered the original ID and receipt. The owner returned 50 while paused and received 49.999 after the external payout fee. |
| [Uncertain request](../verification/pool-missing.mjs) | Chromium tested both delivery orders. A lost closure reply was recovered after restart. A late transfer conflicted with code 10. When the transfer committed before closure, the owner recovered its 25 ckUSDC receipt. Two separately reviewed returns restored 250 available. A 4.004 bid hold, the other customer's 0.501 lock and all five ledger histories were preserved. |
| [Changed and repeated upgrade](../verification/keep-pools.mjs) | The previous [order recovery build](CLOSURE.md) supplied the live book, payout lock and closed order key. The new image retained three named pools, an unused pool key closure and both owners' immutable receipts through another upgrade. A delayed top-up and a legacy order could not use the closed pool key. Both owners returned all cash while paused. |
| [Interrupted updates](../verification/pool-trap.mjs) | A disposable instrumented image interrupts creation, planning, balance changes, journal publication, return and receipt construction. The test checks the original state before continuing through KEEP and a clean full return. |

## Cost and finite capacity

The [cost scenario](../verification/pool-cost.mjs) used two owners with 64 pools each and 256-byte UTF-8 names. It retained 386 receipts and checked the 65th pool refusal for each customer. Peak cash across pools was 1,280 ckUSDC. Both owners finished with 640 free, a 4.004 bid hold and a 0.501 payout lock. Ledger histories stayed unchanged.

| Operation | Measured updates | Instructions | Of which page access |
|---|---:|---:|---:|
| Create | 128 | 273,362,908 | 236,560,000 |
| Fund | 128 | 269,950,132 | 244,400,000 |
| Full return | 128 | 291,684,058 | 266,080,000 |

All 406 measured updates and 22 queries together used 893,364,347 instructions. They made zero outbound calls, timer sets or timer dispatches. The first eight funding operations used 15,652,735 instructions and the last eight used 18,322,793. Page access contributed about 91% of funding cost. The heap was 481 pages at both endpoints. The peak dirty count was 12 heap pages and zero stable pages. The largest measured owner response was 17,043 Wire bytes.

These are PocketIC observations. They cover neither the 16-owner maximum nor a 65,536-record rebuild. Each funded pool reserves one Rechain record for a full internal return. Existing exit and recovery rights are deducted separately. The [capacity checks](../verification/poolbounds/README.md) rely on the current lifetime inbound transfer limit. Revisiting that limit requires checking the credit ceiling again.

## What was checked

The [Motoko replay](../verification/poolreference/README.md) exercised 14 groups, 101 observations and 23 deliberate changes. The [original browser code](../verification/poolreference/client/README.md) supplied nine cases and five controls. Repeated original transfers and missed list updates motivated permanent request keys and confirmation by ID.

The [funding model](../verification/poolfunding/README.md) explored 305 states with nine witnesses and 26 deliberate faults. The [closure model](../verification/poolclosure/README.md) explored 620 states with nine witnesses and 18 faults. Both use the RSX IC target and Rechain semantics. Nine integer checks have separate boundary witnesses and controls. [Prefix replay](../exchange/src/venue/tests/pool_replay.rs) reconstructs the venue after every action, using the retained label as well as the original bytes. None of these checks supplies a general refinement proof for Rust or proves eventual reply delivery.

[The separate quota rehearsal](../verification/pools/recovery-quota.mjs) checked 324 submissions against the same image. All 128 closures replayed with identical results. A 129th close failed with capacity code 7. After reopening, the original instruction on that key could still commit. Keys already closed remained unusable. Both owners returned all pool cash while paused. The [PocketIC receipt](pools-quota.json) is retained separately from the combined scenario archive.

## Release evidence and limits

The [local release record](pools-release.json) pins a 3,144,341-byte Wasm build, [315 application inputs](pools-sources.tar.gz), 386 verification files and [83 reviewed reports](pools-cases.json). The [archive](pools-evidence.tar.gz) holds 127 matching report digests, including 106 installed reports with 23 KEEP checks, 15 workloads, two route controls, the IC and settlement evidence and the workload summary. All 75 previous Wire methods retain their contracts. The six [pool methods](../verification/pools/API.md#wire-methods) are additions.

The combined run passed 215 Rust tests, 172 JavaScript tests, 44 coverage checks and 14 native witness replays. The seven exchange design groups used 83 witnesses and 66 deliberate faults. The gate checked 34 supplemental model groups and eight rollback suites with 47 named interruption sites, plus a separate route probe. The settlement check covered 31,552 bounded states. Its result remains conditional on 11 assumptions. The checker leaves correspondence with the implementation unresolved.

The [separate isolated workload](pools-workload.json) used 12 accounts and at most six simultaneous requests for the sustained run. PocketIC completed 1,152 orders with 576 fills in 2.851 seconds of local harness time, with no refusals, timeouts or outstanding requests. Its p95 was 14.38 ms. Sampled order, replay, cancel and sweep paths made no outbound calls. A sampled payment used one ledger call and one timer dispatch. These measurements do not predict subnet latency or throughput.

The [coverage review](../PARITY.md) still has **22 locally verified, 67 partial and 17 open** cases. J-05, J-14 and M-01 now have installed cash tests. None of those tests opens a financed position. The local identity selector, bounded journal, limited asset profiles and unverified production recovery assumptions remain release blockers. See the [release criteria](../MULTIDEX.md#g-release-gates).

### Separate research and regression results

* [R-10](../verification/replacement/README.md) characterizes a missing receipt on the previous and current images. A failed replacement returned 8.008 ckUSDC of bid holds to available cash across two cancellations. Both cancellations survived the upgrades. A later credit of 25 did not revive either bid. An actual payout completed once. A previously busy order was retryable. The original replacement refusal code was lost and the successor key remained available to another operation. The [retained 251-submission report](../verification/replacement/keep.json) tests this gap independently of the 106 reports above.
* [The original LP replay](../verification/lendingreference/README.md) covered 16 groups, 78 compiled Motoko observations and 30 deliberately altered rules. The interpreter independently matched 76 observations. A low-supply case confirmed that an entrant could redeem more cash than they deposited, at the expense of an earlier holder. The [cash-only design](../verification/lendingcash/README.md) exercised 269 states, 28 ordered traces and 27 controls. [32 arithmetic checks](../verification/lendingbounds/README.md) cover a proposed issuance cap, entry and exit value limits, and alternatives for the exit fee. Those proposals change the original economic rules. Fee ownership and rounding still need an explicit policy decision. No LP facility is enabled by this release.

The [proposed R-10 design](../verification/replacement/INTEGRATION.md) records both substeps in one decision. [The bounded model](../verification/replacementic/Replacement.tla) explored 268 states, reached 22 ordered witnesses and detected 29 deliberately changed rules. It distinguishes a busy preflight from a capacity refusal after cancellation even when both return code 7. The running image still lacks this receipt.

## Reproduce locally

For a quick offline integrity check, run `python3 -B verification/pools/review.py --current`. This compares the current checkout and retained reports to the reviewed record without starting any services. Omit `--current` to check the retained build after development moves on. The recorded digests identify the reviewed local files. They confer no deployment authority.

Use the [exchange setup](../exchange/README.md) and the cached tools specified by the linked checks. Run these commands from the workspace root. In the combined command, set the three run directories to the locations printed by the corresponding core, exchange and journey commands. Keep separate profile runs idle during measurement.

```bash
manifest=artifacts/pools/exchange.manifest.json
python3 -B verification/release.py --check-closure-baseline
bash multidex/verification/check.sh --check
bash exchange/check.sh "$manifest"
LOCAL_PATH_JOBS=6 bash verification/paths.sh "$manifest"
bash verification/pools/recovery-quota.sh
bash verification/replacement/rehearse.sh
python3 -B verification/replacement/check.py
bash verification/replacementic/rehearse.sh
python3 -B verification/record.py "$rehearsal" "$additional" "$additional/cases.json"
bash verification/check.sh "$core_run" "$rehearsal/design" "$rehearsal" --measure "$additional"
python3 -B verification/receipts.py results/pools-release.json results/pools-evidence.tar.gz
python3 -B coverage/check.py --require-verified
```

The last command intentionally reports incomplete coverage with a failing exit status. The combined command validates the retained rollback controls. Run the eight scripts under [verification/pools](../verification/pools/) ending in `rollback.py` in a disposable copy with fresh output paths to reproduce the instrumented builds. The two pool model runs are part of the combined check. Repeat the separate LP design work with the following commands.

```bash
set -eo pipefail
python3 -B verification/lendingreference/replay.py --check | cmp - verification/lendingreference/replay.json
python3 -B verification/lendingbounds/check.py --check
bash verification/lendingcash/rehearse.sh
```
