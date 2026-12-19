# Maker batch and replacement checks

[Maker.tla](Maker.tla) checks the maker commands in [section 4.4](../../MULTIDEX.md#44-cancel-replace-and-disconnect), [section 8.2](../../MULTIDEX.md#82-progression-and-maker-behavior) and the [RSX retry rules](../../MULTIDEX.md#decisions-refusals-and-retries). The reference at commit `087d668bfece20ccdc0646e284c55848b8d407ec` [processes bulk items in order](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L14073-L14106) and [keeps a successful cancellation if placement fails](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L14108-L14173).

The reference stages accepted quotes and touches the disconnect timer before it knows the outcome. This RSX design checks immediate local spot decisions with owner-scoped keys. A live lease renews only on a committed decision. A replay, a rejected item or an oversized batch cannot extend it. An expired lease cannot rearm itself through a trading call. The replacement keeps the old market and side. The reference submits an untimed plain limit. The model also checks an absolute deadline on the replacement.

## Decisions and evidence

TLC explored 484 distinct states with an empty final queue, reached 23 named witnesses and detected all 19 deliberate faults.

| Scenario | Required outcome |
|---|---|
| Batch of 0, 1, 2, 31, 32 or 33 items | At most 32 regular or post-only items are processed in sequence. At 33 all positions report oversize and the book, holds, leases and journal stay unchanged. |
| Mixed batch | A malformed item leaves later items eligible. A crossing post-only ask receives a terminal killed receipt. A regular ask takes the single bid, then another post-only ask rests at that price. An exact duplicate returns its receipt. Changed terms conflict. |
| Last slot or funding limit | The first eligible item wins the last slot. With 32 free units, a 31-unit ask leaves one. An intervening request for three fails and the final one-unit request still succeeds. |
| Owner or terms change | Two owners can reuse a numeric key. Another owner cannot cancel the original. Changed price, quantity, market, side, order kind, deadline or replacement target cannot claim a prior success. |
| Replace one resting ask | The owner starts with 32 free and two held. Cancelling releases two once. A replacement for 33 leaves one free and 33 held. A request for 35 leaves 34 free and no open replacement. |
| Lost reply | A retry of a successful placement returns its first acknowledgement, even after a pause or the old deadline. Its current status is separate. If the second dispatch failed, the closed target refuses another attempt. The model stores no new placement receipt for a refused second dispatch. |
| Late or paused | An expired original closes as expired and no fresh order is placed. At the exact new order deadline or during a pause, a successful cancellation stands and fresh risk is refused. |
| Storage or reducer refusal | An initial busy decision or lease refusal leaves the original open. A busy second dispatch preserves the cancellation. A refusal by either reducer leaves both owners unchanged for that dispatch. |

Every item uses the SDK's Rechain dispatch and frame checks. Cancellation and placement are two separate dispatches in one synchronous IC message. Each dispatch prepares both the exchange and lease owners. The model keeps its tentative image private until `ICRules!Commit`. A message trap rolls back both owners and all records in that message. Losing a reply leaves the commit intact.

After every message the checker replays the saved actions from the opening image in sequence. For each action it also checks the SDK replay relation. The reconstructed book, lease state and records must match the committed image. Separate checks use literal response vectors, receipt uniqueness, the exact number of records, free and held balances, proceeds, remaining depth and lease renewals. Two deliberate controls commit only one owner's change after a refusal by the other. The remaining controls change boundaries, caller or item identity, ordering, post-only behavior, holds, cancellation, retry, lease renewal, rollback or journal persistence.

## Reproduce

Run from this directory with CDK RSX CLI 0.1.5, Python 3 and Java 21. The runner uses the repository's pinned TLC 1.7.4 JAR. Set `TLC_JAR` to an absolute path for another copy of that JAR.

```sh
out=$(mktemp -d)
python3 check.py "$out/run" --check
```

[check.py](check.py) requires a fresh output directory and checks actual module loads, input and configuration digests, the drained TLC queue, witness traces and noninitial counterexamples to `MakerSafety`. It compares a deterministic summary against [the reviewed result](summary.json). The raw logs retain full configurations, trace choices and paths. Omit `--check` to inspect a changed design before replacing the reviewed result.

## Bounds

The 27 directed scenarios use two authenticated owners, a single ask market, one initially resting ask, a separately funded one-unit bid and up to 32 item positions plus a 33-item refusal. The only fill executes one unit at one quote unit and the fees round to zero. A recorded count distinguishes simultaneous lease renewals in a single message. This design check covers the selected schedules. It cannot establish arbitrary batch combinations, general matching or fee arithmetic, timer delivery, fairness under load, translation to Rust, live installation safety or recovery of an unrecorded placement error after a lost reply.
