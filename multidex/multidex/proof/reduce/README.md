# Protective margin close

A player closing a two-lot long may already have a one-lot sell waiting.
If that sell fills first, the close may sell at most one more lot. If the
position flattens and reopens, even in the same direction, the old close
has no authority to touch the new position. [ReduceOnly.tla](ReduceOnly.tla)
checks this proposed RSX rule for [margin exits](../../../MULTIDEX.md#63-position-accounting-and-exits).

## Why reserve separate capacity

The reference [exempts closes from the load gate](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L12849-L12859).
[Close placement](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L15498-L15552)
still uses [the shared staging limit](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L2921-L2945).
At 32 outstanding ordinary requests a player can pass the first gate and
fail the second. The proposal keeps one protective slot separate. A pending
close retains that slot across a retry, partial fill or move to the book.
A second close is refused while the slot is occupied. Ordinary work cannot
use it. Admission alone gives no assurance of a fill.

## What TLC checks

The model records the signed net exposure and a position episode number.
The latter advances on reopening. Before servicing each offer, posting a
limit or re-staging, the reducer rechecks direction, episode and live size.
It cancels excess quantity. A flat position or different episode cancels
the entire remainder on that turn. A competing event can therefore leave
a stale intent visible briefly, but the next service cannot trade it.

The invariant compares every result against a separate table for the
two-lot domain, checks that filled, cancelled and remaining quantities sum
to two once admitted, and verifies the recorded state by Rechain replay.
An IC turn that traps must leave the entire prior image and history intact.

| Witness | Required behavior |
|---|---|
| `NeverAtCapacity`, `NeverOrdinaryRefusal` | With 32 ordinary slots full, accept an eligible protective close and refuse an ordinary entry in separate runs. |
| `NeverSecondClose` | The first close retains the protective slot through a retry. |
| `NeverLongCut`, `NeverShortMaker` | An earlier one-lot reduction limits a two-lot offer to one. The short case exercises a resting buy. |
| `NeverAfterFlat`, `NeverNewEpisode` | Stop a close after flattening and after a retry followed by flattening and reopening. |
| `NeverRetryCut` | Re-staging a close after another order fills trims the old size before a new offer. |
| `NeverPartialEpisode` | Keep one completed fill. Cancel the last lot after flattening and reopening. |
| `NeverSplit`, `NeverTrap` | A later offer fills the remaining lot, or its turn rolls back and the first fill stands. |

The controls apply the ordinary capacity gate to a close, trust a stale
size when offered the full remainder, or ignore episode identity on a hit.
Each must violate `ProtectiveClose` after at least one transition.

## Bounds

One owner, one pool, one market, a long or short of two lots, one protective
intent, at most one retry or move to the book, an outside one-lot reduction,
an outside flatten and one possible reopening. Only the signed position and
order quantities are modeled. Outside events are supplied as eligible atomic
changes. Trading authority, prices, financing, collateral, interest, fees,
settling debt, actual liquidation, multiple pools and eventual service remain
separate obligations. A zero position need not imply a debt-free pool.

Use the [application plan](../verification.toml) with the pinned TLC JAR
as described in the [project guide](../../README.md#reproduce-the-checks).
