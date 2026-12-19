# Per-asset withdrawal freeze

[Freeze.tla](Freeze.tla) checks the exchange's emergency controls on the SDK IC target with ICRC enabled. It is separate from application qualification. [The reviewed result](summary.json) records the model, configuration, library and JAR digests and the named witnesses and fault outcomes.

Run from the repository root with CDK RSX CLI 0.1.5, Python 3, Java 21 and the SDK-pinned TLA+ tools 1.7.4 JAR. The runner defaults to the local copy under the multidex build directory. Set `TLC_JAR` to an absolute path to use a different local copy of that version. Choose a fresh output directory.

```sh
python3 verification/freeze/check.py /tmp/freeze-evidence --check
```

Omit `--check` when reviewing a changed model. Inspect the complete traces under `none/` and each control directory. Each trace records the fixture name in `scenario` and the next instruction in `step`. The current recorded decisions are in `journal.history`. A malformed model, a missing witness or any failure other than a noninitial counterexample to `FreezeSafety` fails the control check.

## Decisions checked

Two independent fee-burning ledgers begin with 100 atoms of local obligations each. These comprise 90 free, 8 held and 2 in fee accounts. A payout reserves 20 plus 1 fee. Preparing or cancelling moves those 21 between free and locked without changing total liabilities. A confirmed transfer removes the lock and reduces liabilities to 79. The model executes the payout and a possible independent replenishment through `ICRCLedger.Apply`. A missing reply can leave the local record uncertain whether or not payment occurred.

| Situation | Expected action |
|---|---|
| Operator manually pauses new risk | Unfrozen ledgers still permit exits. |
| Audit returns after another local action | Recheck caller, peer and the selected asset’s movement stamp. Intervening activity on that asset invalidates the read. An unrelated withdrawal can proceed without hiding a deficit. Record a current observation at the latest exchange revision. |
| Current audit finds a balance below the conservative floor | Pause and latch that asset even if already paused or another ledger is frozen. Only dispatched or uncertain payouts lower the floor, by the gross 21. |
| An authenticated payout returns insufficient funds | Pause and latch that asset. Unwind a definitive first refusal. Keep a second attempt uncertain with its funds locked. |
| An asset is frozen | Refuse new payout preparation, dispatch and retry on that asset. Preserve cancellation before dispatch and evidence-based reconciliation after dispatch. The other ledger remains available unless it too is frozen. |
| Funds return or a later audit looks healthy | Keep the latch. A balance alone cannot identify a payment, assign funds or establish that a transfer failed. |
| Controller requests clearance | Recheck authority, pinned ledger and exchange revision after the read. Require actual balance at least equal to all current liabilities, no unresolved payout or pull, and no prepared incoming push for that asset. A prepared unsent withdrawal stays fully included in liabilities. |
| One asset clears | Preserve every other latch and stay paused. A separate resume request can succeed only when neither asset is frozen. |

The IC commit rule and Rechain dispatch record each accepted local action in order. The invariant checks the resulting monetary allocation, a separate admission oracle, revision and complete replay, plus an independent projection of pause and freeze state from the journal. Two controls remove the per-asset movement check or replace it with an overbroad global revision check during audit. Three clearance controls individually omit the global revision check, controller reauthorization or pinned-ledger check. The remaining controls exercise holds, dispatch, retry, the deficit floor, unresolved work, latch isolation and incomplete recording. The movement stamp is modeled for a live read only. The runtime can discard it when rebinding drops all outstanding reads.

## Limits

The model checked 187 states, 23 named witnesses and 20 deliberate faults. The 18 directed schedules include alternative intervening actions and callback results. They are a finite set of histories, with at most one payout ticket per ledger, two attempts, one read in progress and one fixed pending incoming obligation where indicated. The initial reserve levels are fixture inputs. The read captures a pinned balance and revision before another local turn can intervene. Authenticated decisions, final payment evidence and honest peer replies are assumed. A successful outgoing ledger debit and its local outcome share one model turn, with a separate uncertain outcome and later reconciliation path. The model does not exercise every call ordering, asset, possible deposit offset, record capacity boundary or implementation. It gives no guarantee of prompt deficit detection, eventual recovery or suitability for live custody.
