# Populated C13 to C14 pool upgrades

The local campaign passed all 20 PocketIC rehearsals in 38.32 seconds with
three workers. Each of the five pairs exercised three successful upgrades,
a second KEEP on the same C14 image and a deliberately rejected upgrade.
That gives 20 successful stages and five protected rollbacks.

| Installed pool | KEEP successor |
| --- | --- |
| candidate13 | upgrade1314 |
| upgrade1213 | upgrade121314 |
| upgrade111213 | upgrade11121314 |
| upgrade10111213 | upgrade1011121314 |
| upgrade9111213 | upgrade911121314 |

Each rehearsal installs the listed C13 image on a fresh canister and
populates it through the original generated client. The earlier versions
in the directory names identify compiler lineages. This run starts at C13.
It uses the test ledger and an authorized registry principal for activation.
Registry upgrades and live network behavior are outside this test.

## What survives KEEP

* **Trusted ledger.** The unchanged `test/trusted_keep.mjs` reconciles a
  foreign ledger payment with a lost reply. Both clients see the retained
  request. The original client proves block 1 and removes the trust entry.
  The ledger still has exactly two blocks.
* **Private export.** `reopen.mjs` runs the full C13 archive replay, including
  controller authorization, exact batch matching and sparse acknowledgements.
  Both clients recover 101 acknowledged exports and nine pending. C14 owner
  history shows the fee hold at transaction 6 until C13 resumes it. The
  ledger confirms one payment at block 2. The selected order remains selected.
* **Interrupted export.** C13 already has an index, so there is no legacy scan
  to restart. `continuation.mjs` acknowledges sequences 3 and 110 before the
  first KEEP. A new mint settles ahead of the held payment, which arrives as
  sequence 112 for transaction 6. The second KEEP preserves 109 pending
  exports. Both clients replay prior acknowledgements and drain the queue.
  Resuming the market closes the selected order automatically. The archive
  has 113 distinct acknowledged rows after duplicate delivery and a late
  timer. Each ledger has one payout beyond its approval and deposit.
* **Rollback.** The same populated C13 pool drains dispatch while leaving
  the market open. The runner requires the `business fence required` trap
  and unchanged stable memory. The original client confirms the retained
  archive and selected order, then pays the held withdrawal exactly once.

## Reproduce locally

Use the existing pinned release directories, local ledger Wasm, installed
test dependencies, RSX CLI, Node and PocketIC. From this directory, verify
the retained run without starting PocketIC.

```sh
python3 -I -B verify.py
python3 -I -B verify.py --json | cmp evidence.json -
```

For a fresh campaign use an unused label.

```sh
python3 -I -B runner.py replay
python3 -I -B verify.py replay
python3 -I -B verify.py replay --json > target/replay-summary.json
```

The runner checks all ten pinned manifests, their 19 outputs each, the
predecessor links, the five compiler policies and both Wire schemas. It
matches shared fixtures to the source hashes recorded in every manifest
without opening any restored compiler tree. The staged scripts, dependencies,
raw reports and logs stay under `target/<label>/`. The two new scripts and
the local binaries have separate pins.

The verifier checks both ends of every stage, including the second stage's
C14 predecessor, verifies scenario outcomes and rejects 14 altered report
samples in memory. The default check also compares the regenerated summary
with `evidence.json`. This requires the retained `target/current/` outputs.
RSX records absolute paths, so a new label changes the raw report hashes.
