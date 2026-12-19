# Durable placement receipts

[The recovery contract](../../../MULTIDEX.md#102-target-command-and-recovery-contract) proposes a durable business key. This IC design check covers a slice of the first trading journey independently of [the trading model](../trade/SealedTrade.tla).

## What the original exchange does

At commit `087d668`, [getMyOrderStatus](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L14500-L14543) hides foreign orders, includes the caller's pools and can follow a staged ID to a new resting ID while the records exist. [Wallet cancellation](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L14112-L14156) also resolves the staged ID. The controller's [development reset](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L22408-L22455) calls [resetAll](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/lib/OrderBook.mo#L1467-L1483), which restarts order and trade IDs at one. Production rejects that reset.

## What the RSX design adds

A placement binds the authenticated caller, season, venue generation, operation and client request ID. The stored decision binds quantity and deadline. Rechain records the decision, immutable acknowledgement and initial receipt together. Recovery checks the decision before revalidating the request. The active receipt remains owner-visible by receipt reference or either book alias. Each reference includes the generation, which advances even when the season stays the same.

The invariant reconstructs placement order, quantity changes and generation transitions from committed actions. It compares expected owner views against request lookup, direct receipt reads and alias resolution. Replay must reproduce the durable venue state. The model also submits a generation-one placement to every generation-two state and checks for refusal without changes.

| Reachable witness | Acceptance test to repeat against the eventual implementation |
|---|---|
| `NeverSharedId` | Alice and Bob submit client ID 7. Both get distinct receipts. Each sees only their own acknowledgement and order. |
| `NeverRecovered` | Forget Alice's ingress reply after commit. Allow one fill, cancel the remainder and restart before retry. At the request deadline return the original acknowledgement. The current receipt has version 3, requested 2, filled 1, open 0 and cancelled 1. History still has three business actions. |
| `NeverConflict` | Retry the same key with the other quantity at the deadline. Return a conflict and leave the entire chain unchanged. |
| `NeverStaleCancel` | Reset after Alice stages order 1. Allocate order 1 to Alice again, restart and deliver a delayed cancellation from the previous generation. Refuse it and preserve the new order. |

Both controls must violate `DurableReceipts`. With `SharedKey.cfg`, the first placement exposes its acknowledgement to the second caller. With `BareId.cfg`, the old cancellation closes both lots of the new order.

## Scope

Two wallet callers can place once per generation with quantity two or three. Only Alice loses a reply. New placements precede the common request deadline. A final retry tests the decision at that deadline. A restart rebuilds the index from an intact ordered history. One same-season reset may follow Alice's first staged two-lot order. The reset clears active lookups. The model retains the action log as replay evidence and assumes no rollback or wrap of the generation counter. A real wipe or restore needs a durable generation floor outside any data being replaced.

Alias numbers are illustrative. Timing eligibility, prices, fees and balances belong to the separate trading check. This model excludes durable business refusals, unseen requests delivered after expiry, pool delegation, archive retrieval, storage encoding, arbitrary resets, cancellation request deduplication and implementation correspondence. The witnesses show reachable outcomes under these bounds. They give no guarantee of eventual delivery.
