# Retaining orders and fills across book compaction

[Rollover.tla](Rollover.tla) checks the active book and retained history for the spot portion of [P-06, R-02, R-03 and R-07](../../MULTIDEX.md). The [venue memory](../../exchange/src/venue/memory/v3.rs) keeps permanent order IDs, closed tickets, original fill participants and indexes. [Private queries](../../exchange/src/spot/query/archive.rs) use those identifiers. The model scales the working book to eight rows. It retains all previous records.

## The customer’s view

A trader can request another page of fills while other orders match. Every fill in this fixture has the same timestamp. B owns fill 1 and fill 3. Fill 2 belongs to A and C. B asks for one row at a time and receives ID 1 with a high water mark of 3.

| Event | Required outcome |
|---|---|
| A buy requires space in a full book with two resting asks | Capture the maker and taker of every old fill before moving slots. Keep resting order IDs 5 and 7 in that order. Assign the buy ID 9 and its execution ID 4. Order 5 fills first and remains partially open. |
| KEEP and continuation of B’s page | The next page through 3 has only ID 3. Polling after 3 returns ID 4. No private counterparty key is exposed. Skipping another customer’s fill creates no gap. |
| B retries the retired order with key 1 | Reproduce the successful outcome. Changing its quantity conflicts. A also used key 1, independently. Neither retry changes recorded state. |
| A adds order 10 and cancels through 7 | Release three lots from the original two asks once. Order 10 remains live even though its compacted slot is below 7. |
| Four more orders and another rollover | Append fill 5 against order 10. Preserve all earlier fills. A newer archive page for A can now see retired order 5, which closed later than orders with higher IDs. |
| B exports private history | A fill cursor may be a global ID owned by someone else. The account archive requires a matching revision and caller-owned cursors. A stale revision yields code 10. A foreign order or fill cursor yields code 2. |

The full path is the 16-action `NeverArchive` witness. The other initial books check one remaining slot, a two-ticket swap needing both slots and an entirely live book. A single order that fits can use the last slot directly. The paired request represents a terminal unfilled pair requiring two linked receipts. An entirely live book cannot accept another order and must leave the entire prior image intact.

## What the invariant checks

The reference book records each permanent ID in a flat sequence with no slot reuse. The candidate model has a packed book, active executions referencing slots, closed orders, immutable executions and separate private indexes. `RolloverSafety` compares them after every step. It checks every ticket, released quantity, resting sequence, immutable fill, both sides of the ownership index and the exact accepted journal actions. The sum of unresolved resting rows and active fill count never exceeds the current row count in this fixture. Each fill exhausts at least one order, so a separate fill-capacity trigger is unnecessary for this matching rule.

- Rechain dispatch checks business decisions, journal admission, owner isolation and replay. Replay starts from the given populated prefix. The reserve owner sends nothing. The maker timer is disarmed.
- ICIngress distinguishes a forgotten reply after commit from an interrupted turn. ICRules handles a late trap and a turn that exceeds its budget. An admitted retry after interruption creates one record. A duplicate after reply loss creates none.
- ICInstall and ICManagement model an authorized KEEP upgrade and a failed restore hook. A failed hook rolls back its provisional writes. The model assumes a compatible heap layout and omits the Rust schema conversion and outstanding callbacks.
- ICQuery captures separate ordinary reads. A page is limited to 1 through 200 rows. A cursor beyond the resolved upper bound or a bound beyond the latest fill fails with code 2. Limits 0 and 201 fail with code 5. An empty page returns its input cursor. ICCycles is an SDK dependency of ICQuery. This check makes no cycle-cost claim.

These are finite design checks. The fixed quantities represent funded spot lots at a single price. The model abstracts currency precision, fees, matching at multiple prices, withdrawal locks, expiries, defragmentation costs, corruption and eventual progress. It does not implement a pool, season reset or external archive. The [installed wallet scenario](../rollover.mjs) covers a 202-fill snapshot, a concurrent append and an export. The [restart test](../keep-fills.mjs) compares 320 paired receipts before and after KEEP and a final execution after restore. The pool and season cases of P-06 still require separate evidence. The [atomic swap model](../atomic/README.md) handles two-leg settlement. [HistorySafety](../history/README.md) checks private snapshot and withdrawal page consistency.

## Run locally

Use CDK RSX CLI 0.1.5 and TLA+ tools 1.7.4 from the workspace. The runner defaults to `multidex/target/tools/tla2tools.jar` and accepts `TLC_JAR`. From the workspace root run

```sh
out=$(mktemp -d)
python3 -B verification/rollover/check.py "$out/model" --check
```

The [runner](check.py) checks loaded IC and Rechain sources, CLI and TLC identities, the full safety queue, expected action traces, successful witness detection and a specific violation of `RolloverSafety` for each fault. The [reviewed summary](summary.json) records 67 distinct states, 19 witnesses and 33 detected faults. The faults include reversing maker order, reusing a slot as a public ID, discarding the first archive on the second rollover, attributing a fill to a moved maker, replaying an accepted action twice, losing an index, leaking history after a trap, using a local slot as a cancellation watermark and removing the caller or revision checks on archive reads.
