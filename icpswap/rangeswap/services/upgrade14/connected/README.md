# Which fills survived maintenance?

**All nine existing fills were readable after the local upgrade.** The same
pool then accepted a tenth trade from the old client. Both public services
caught up to ten. The owner's refused withdrawal stayed reserved until the
owner resumed it. The ledger paid 98 atoms once, after a fee of 2.

This [registered C13 to C14 run](../connect-scene.mjs) used registry V5,
one C13 receiver, one V2 catalog and two fixture ledgers in PocketIC. Only
the pool changed code. The receiver accepts authenticated Reactor messages.
The catalog polls the pool. The private archive records completed operations.

## Read the right counter

| Checkpoint | Committed trades | Reactor receipts | Catalog imports | Catalog rows saved | Private rows acknowledged | Reserved atoms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Receiver paused | 9 | 0 | 3 | 1 | 0 | 100 |
| Before maintenance | 9 | 5 | 3 | 1 | 0 | 100 |
| After registration | 9 | 5 | 3 | 1 | 0 | 100 |
| After all public deliveries | 10 | 10 | 10 | 10 | 0 | 100 |
| After the owner's withdrawal | 10 | 10 | 10 | 10 | 0 | 0 |

The [installed log](../target/batch-v96bs5zf/checks/connected.log) also
shows a pending application message when the producer had no outgoing
transport work. The receiver still had one incoming message. Planning
refused this state and a stopped receiver. Advancing delivery from two
to five also invalidated the first approval. Losing the registration
reply left the task in `Confirming`. Restoring the original approval
allowed the operator to verify the committed revision without registering
again.

**For owners**, use the original pool, wallet and request number to check
payment. A saved catalog row says nothing about your payout. In this run the
pool's second ledger stayed at height 11 until the owner resumed request 2.
The receipt then named block 11 and the height became 12. Both resting
orders remained in place.

## What the operator must verify

- [Enrollment](../connect.mjs) retains the successful one-time setup of both
  Reactor peers. This fixture requires at least one confirmed fill. Public
  activity status omits the peer ID. Recreating the coordinator is supported
  while the fixture survives. Losing the trusted enrollment stops planning.
- [Private decisions](../connect-history.mjs) establish execution order. Join
  each completed request to its physical transaction and the Rechain index
  where the trade committed. A funded trade commits after its deposit succeeds.
  Identical outputs can belong to distinct trades. Compare direction, requested
  and effective input, minimum, swap fee, residual and gross output.
- [Catalog review](../connect-catalog.mjs) requires fresh ownership publication
  at approval. Two mode transitions leave the old publication two records
  behind, even if its own dirty flag is clear. Refresh and check the new
  revision after opening. Read balances and permissions from the pool.
- The [stopped-pool run](../target/batch-v96bs5zf/checks/drift.log) saved a
  second catalog row and acknowledged it after the backup. Both attempts
  halted at `Ready` with the original snapshot, source code and registry
  revision intact. Zero installations occurred. Examine the independent
  services before any retry. The coordinator cannot silently accept the new
  cursor. An approved recovery process for permanent drift remains open.
- Resuming dispatch and restoring mode can wake scheduled work. The
  [coordinator](../coordinator.mjs) verifies registry membership and the
  management version on both sides of each new inventory. A changing version
  stops the attempt. After mode restoration the market may already be open.
  A retry reads the result again without repeating the transition.

## Wallet funding and refunds

In the [funded run](../target/batch-v96bs5zf/checks/funded.log), the first
ICRC-2 input of 1,000 produced 996 gross. The next 100 failed its minimum
and returned as a refund. A staged input of 1,000 produced 997 gross in
the other direction. Only two trades appeared publicly. The consumer had
one receipt and the catalog had two imports with one saved. The private
exporter had acknowledged transactions 1 and 7 of seven completed rows.
The pending IDs were 2, 3, 4, 6 and 8. Transaction 5 was the held
withdrawal and remained open. Both clients verified all six transfer
receipts and repeated requests without moving funds a second time.

## Evidence and limits

The [design](DESIGN.md) and [two finite models](proof/README.md) cover
8,564 states, 20 witnesses and 24 deliberate faults. The [independent
verifier](results.py) recomputes Q96 trade outputs, credits, vault totals,
ledger heights and receipt indices. [Recheck instructions](../README.md#recheck-locally)
include the archived order and original upgrade runs.

These checks use a single catalog source with fixture token labels and no
delegated admins or visibility overrides. They require a complete diagnostic
history of at most 1,000 Rechain records, including any needed mode changes.
Waiting for an uncertain transfer, an executing order or missing evidence
can prevent maintenance. Read-only comparisons do not freeze other services.
The local exporter uses temporary files. Independent backup, durable
operator approvals, live enrollment recovery, long-history replay and
external review are still required before deployment.
