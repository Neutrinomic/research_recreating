# Journal capacity for accepted transfers

[ExitRecovery](../../exchange/proof/recovery/README.md) defines when absence or payment can be established. [ExitRollover](../../exchange/proof/rollover/ExitRollover.tla) requires room for a replacement. [Journal](Journal.tla) checks whether accepting new work can consume the entries those decisions still need.

With the earlier cutoff, 130 remaining entries could admit a withdrawal preparation. At 129 both dispatch and cancellation were refused. The [admission rule](../../exchange/src/history.rs) now requires room for the first dispatch when preparing a withdrawal and preserves the cancellation even if another request later consumes the surplus. With no other transfers, preparation requires 201 entries plus one per armed maker lease. A previous lock can still cancel at 129.

## Counting obligations

Normal admission, including controller repair, requires more than 1,024 entries left out of 65,536. At that cutoff, the largest protected budget is 797 entries. The original 781 cover trading and transfer obligations. Up to 16 more cover maker disconnects.

| Outstanding work | Maximum entries |
|---|---:|
| One cancellation per order, with no new orders in the tail | 128 |
| One emergency freeze per asset, latched until controller repair | 5 |
| One terminal decision per current transfer in status 1, 2 or 3 | 128 |
| One refusal or uncertain reply per send still in status 2 | 8 |
| First 64 intermediate history pages for each of eight unresolved sends | 512 |
| One expiry or disarm per armed maker lease | 16 |

For new work the gate conservatively retains all 133 order and freeze entries. It adds the current number of armed leases for preparation (4), dispatch or retry (5), and surplus history pages (20). It counts active transfers and outstanding replies from the current projection and subtracts completed pages from each protected scan. A fresh withdrawal must fit another 68 entries for preparation, dispatch, callback, 64 pages and terminal decision. A prepared ticket already owns the terminal entry, so first dispatch needs 66 extra. A retry already owns its pages and needs two more entries. A deficit reply latches its freeze in the same record as the outcome. A delayed reply cannot consume a second entry after the terminal decision.

At or below the cutoff, a maker may explicitly disarm (23, side 0). Arming or rearming (23, side 1) is refused. A sweep (24) must retire at least one lease or order. The model charges order cancellation (11 or 26) and lease retirement separately, even when one sweep could handle both. A trading instruction that refreshes an existing lease leaves the count unchanged. The [disconnect model](../disconnect/README.md) checks renewal, eligibility and timer behavior separately.

Each committed protected operation reduces the actual outstanding work by at least one entry. Interleaving other operations preserves that bound because discretionary admissions must leave room for their new obligations. Each send covers 64 intermediate pages of eight rows and the final page in the terminal record, up to 520 rows. Longer scans use only surplus. If it runs out, the cursor and funds stay unchanged. Authenticated positive evidence can still use the terminal record.

This is a finite record budget. Ledger access, proof validity, storage bytes, stable memory, cycles, migration and eventual completion are outside this model. An older installation already below its obligations needs an independent preflight before migration. No admission change can restore entries already spent.

## Reproduce

From the workspace root with the pinned CLI and TLC JAR, use a fresh output directory.

~~~sh
python3 verification/auxiliary.py /tmp/journal-evidence --check
~~~

The [runner](../auxiliary.py) runs the IC checks from the exchange directory and compares them with the [reviewed summary](../auxiliary.json). It generates the lease mutation configuration in the evidence directory from the safety configuration. Inspect `journal/safety/NeverLastLease.log` and `journal/lease/Safety.log` inside the output directory. For the production counts and reducer, run `cargo test --locked --lib history::tests` from the exchange directory.

The bounded IC run checked 10,914 states with two transfer slots, a 14-entry tail, one order, two freezes, zero or one armed lease and two protected intermediate pages per send. Four witnesses reach a drained journal, an uncertain retry with both pages complete, a surplus page and a sweep that spends the last entry on lease expiry after both transfers finish.

Each control violated the independent obligation count or admission check. The controls restore the old cutoff, omit reply capacity, allow unlimited scans or omit the active lease reserve. In the last case, a retry leaves 11 entries for 12 obligations. Two in-flight transfers need four each, the order and two freezes need three, and one armed lease still needs its own entry.

The model assumes one journal entry per accepted action, no entries for replays or refusals, validated request identity and a latch that cannot reset inside the tail.
