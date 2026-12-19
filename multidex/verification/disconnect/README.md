# Maker disconnect and wallet expiry

[Disconnect.tla](Disconnect.tla) checks a rolling `cancelAllAfter` switch for the [maker journey](../../MULTIDEX.md#82-progression-and-maker-behavior). The [original cancellation rules](../../MULTIDEX.md#44-cancel-replace-and-disconnect) allow a refused action to refresh the switch and a locked order to survive a sweep. This design tightens both rules. It also retains J-13’s absolute order deadline. The [departure model](../../multidex/proof/departure/README.md) separately covers price calls in flight, fees, replies and offline users.

## Contract

Alice begins with two lots held on each of markets X and Y, one free lot on Y and a hard deadline at five seconds on X. Bob has a separate hold of one lot on Y. A new Alice order may use the free lot. The IC clock starts at zero.

| Event | Decision checked |
|---|---|
| Bind a version 1 checkpoint to version 2 | Preserve orders and initialize an inactive lease at generation zero. For each accepted action the order and timer reducers use one snapshot and commit together. |
| Owner arms or disarms the switch | Require the current generation, including during a trading pause. Advance the generation on success. Clamp the window to 5–86,400 seconds. Zero requests five seconds. Only an explicit null request disarms it early. |
| Owner enters a new order or successfully cancels before the cutoff | Renew from the current time and leave the generation unchanged. A replay, a rejection, a passive fill or an unauthorized disarm cannot extend the window. |
| A match attempts to take liquidity at or after a deadline | Check the current time before filling. A timer may still be pending. Preserve earlier fills and release only the remaining lots. |
| Window expires | Disarm once, advance the generation and release all of Alice’s wallet holds across both markets, including during maintenance. Preserve Bob’s hold. A new order alone cannot revive an expired switch. |
| An old callback runs at five seconds after renewal at four | Close X on its hard deadline. Keep Y open until the new nine-second cutoff. Early disarm also preserves the hard deadline. |
| KEEP reloads state | Rebuild both reducers from the checkpoint and journal using each recorded timestamp. Reloading cannot grant extra time. |

The [venue](../../exchange/src/venue/mod.rs) commits overdue work as a sweep (24) before deciding a control (23). Both decisions occur in one IC turn. A successful control appends a second record. A refusal leaves the sweep committed. Two witnesses compare requests at exactly five seconds after trading pauses at four.

* `NeverStaleArm` submits the generation observed before expiry, 1. The sweep releases the remaining holds and advances the generation to 2. The [maker reducer](../../exchange/src/maker/mod.rs) refuses the stale request. Only the initial arm and the sweep appear in the journal.
* `NeverPausedArm` lets the timer sweep first. The owner submits generation 2 and successfully rearms while still paused. A third record advances the generation to 3 with a ten-second cutoff.

`WalletSafe` compares each operation against a separate pre-state rule for record order and count, generation, order eligibility, remaining lots, fills, lease renewal and expiry count. It also checks each market’s lot conservation, Bob’s isolation, the immutable hard deadline and joint journal replay. `Cleanup` requires outstanding expiry work to clear eventually, assuming weak fairness for the clock and timer service. The safety checks make no scheduling assumption. The delayed-service witness pauses trading at four seconds and releases both holds at nine seconds after a five-second cutoff.

## Reproduce

Run from the workspace root with Python 3, CDK RSX CLI 0.1.5, Java 21 and the SDK-pinned TLA+ tools 1.7.4 JAR. The runner reads `multidex/target/tools/tla2tools.jar` by default, or accepts the same JAR via `TLC_JAR`. Use a fresh directory.

```sh
python3 verification/disconnect/check.py /tmp/disconnect-evidence --check
```

The [reviewed summary](summary.json) binds the model, configurations, runner, SDK modules and JAR to the results. Both [safety](Disconnect.cfg) and [progress](Progress.cfg) explore 6,038 distinct states. Eighteen named witnesses exercise the contract. Fourteen faults must refute `WalletSafe` after initialization, including acceptance of a stale generation and rollback of a sweep after a refused control. The fifteenth disables timer service while paused and must produce a temporal counterexample to `Cleanup`. The output directory contains the full TLC logs and generated fault configurations. Omit `--check` to review changed results before updating the recorded summary.

## Bounds

The clock visits 0, 4, 5, 9, 10, 86,400 and 86,405 seconds. Initial requests sample 0, 4, 5 and 86,401 seconds. At most one user operation, match, pause or KEEP can occur per time slot at 4, 5 and 9 seconds. Timer service can interleave independently. Progress applies to work that becomes due in this horizon. It supplies no bound on service delay or cancellation time under continuing renewals.

The model assumes authenticated requests, accurate admission decisions, monotonic IC time and an intact checkpoint and journal. It treats KEEP and checkpoint binding abstractly. It tracks wallet lots and excludes pool orders, competing price priority, external ledger transfers, migration bytes, production queue capacity and real timer delivery. The result is a bounded design check. Runtime tests must separately establish that all matching paths enforce the cutoff and that deployed storage and timers recover as modeled.
