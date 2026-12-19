# Physical retention of local prices

[Window.tla](Window.tla) checks one market's two live entries and all 120 physical diagnostic cells under the [local price contract](../prices/CONTRACT.md). It supplements the [collection model](../prices/README.md) with a long delay between timer executions.

An active round and a retained sample have different lifetimes. With no timer, round 1 can remain active while the second live entry processes rounds 2 through 120. At the next dispatch the backing cell for round 1 can be reused. Checking for a free live entry alone would allow an old active ID to refer to the replacement cell.

## Admission rule

1. Bind reads, reports and repeated starts to the current epoch, the exact round ID and an age strictly below 120 seconds. Check the ID even when the new occupant of its cell is fresh.
2. Require consecutive new IDs and at least one second between starts. Before admitting the new round, remove **every** live entry aged at least 120 seconds. Preserve the order of the surviving entries. If two remain, reject the start.
3. Write only the selected cell and active index in the proposed price state, advancing the dispatch metadata. Forgetting a round cannot publish an observation or authorize spending. Commit the proposal and alarm together. A trap leaves the previous state and alarm intact.
4. Derive a timer's work from the current live entries. Even an already queued timer can only seal due rounds and rearm for the earliest remaining deadline. The old ID has no authority over the replacement.

The slot is `id % 120` with a one-based offset in TLA+. Within one epoch, different IDs sharing a slot differ by at least 120. With consecutive dispatches at least one second apart the older row is outside retention at replacement. This argument explains why exact equality must expire the old entry. The invariant independently checks the replaced row's age, the new cell binding, the surviving live IDs, the unchanged other 119 cells and the publication and spending counters.

## Checked histories

* The wrap history opens round 1 at second 1, then opens and completes rounds 2 through 120 in 238 more ingress updates. It queues an overdue timer before accepting round 121 at second 121. Reads and reports for round 1 return 8 immediately before and after the write. Round 2 remains visible at age 119. The stale wake leaves round 121 open with deadline 129. Its own deadline then seals it.
* Staggered dispatches retain the younger live ID, and a longer delay forgets both old IDs before admission. Boundary checks cover early attempts, skipped IDs and retained replays.
* Epoch rotation leaves physical rows in place and clears the active index. An old request returns 10. A current-epoch read of an old row returns 8. Separate histories cover failed admission with rollback and retry, staggered timer completion, and delayed timer completion.

The model uses the pinned ICClock, ICIngress, ICRules, ICQuery and ICSystemTasks semantics. Timer eligibility can precede a later start or rotation. The model checks one bounded schedule per history in whole seconds. A qualifying final report represents completion of an otherwise valid round. Price selection, reporter authorization, native storage layout, migration, scheduler liveness and equivalence to installed Wasm require separate evidence.

## Reproduce locally

Use CDK RSX 0.1.5, Java and the pinned TLA+ tools 1.7.4 JAR. The checker uses `multidex/target/tools/tla2tools.jar` or a local copy supplied as `TLC_JAR`. From the workspace root run

```sh
out=$(mktemp -d)
python3 -B verification/pricewindow/check.py "$out/window" --check --jobs 2
```

[The checker](check.py) verifies the IC target and module digests, the complete search, every witness and every deliberate fault. The [reviewed summary](summary.json) records 309 distinct states, 8 reachable histories and 17 detected faults.

## Alarm abstraction

The modeled alarm is the next required deadline. The [Reactor driver](../../exchange/src/prices/timer.rs) may also receive a previously scheduled, earlier wake after a decision or rotation. It rechecks current state before doing work. Empty call sets describe business calls. The [installed cost scenario](../price-cost.mjs) measures the additional IC timer self-dispatch and callback. These checks do not establish equality of every timer or system call between the model and the installed image.
