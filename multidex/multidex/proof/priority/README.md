# A fair turn in a ranked market

Two players each bid for one SOL at 101. One SOL is for sale at 100. Both bids can pay all fees. If the exchange accepts Alice first, changing Bob's fee level or switching his client from the browser to the API must leave the trade with Alice. If Alice's cancellation is valid before her turn, Bob gets the next chance.

This [ranked-season proposal](RankedPass.tla) changes [the reference fresh release rule](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L4395-L4459). There, access rank comes before timestamp and ID. A new [bounded release pass](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L4230-L4252) can recalculate the eligible set. Apply the proposal to a fresh competition with the rule published in advance. Finish previously accepted orders under the rules they were promised. The resting book still uses [price, time and ID](../book/README.md).

## What the exchange must remember

Assign an immutable sequence number in the same server turn that accepts the bid. For this single market, freeze the set of staged tickets accepted strictly before the dispatch that produced the accepted price. Persist the set, delivery cursor and decisions. Each turn visits one ticket. Recheck cancellation before filling, skip a cancelled ticket without taking a lot, and let an unmatched limit rest. A later arrival waits for another pass. A restart reconstructs the same records from the logged initial image and actions.

In the fixture, tickets 1 and 2 arrived at times 1 and 1 or 2. They trade through opposite channels and have opposite access ranks 0 and 2. Internal ticket 3 arrived at time 2 or exactly at dispatch time 3. Ticket 4 can arrive at time 4 between pages. One or two lots are available. At most one cancellation is already authorized. Times are ordered fixture values.

## What TLC checks

- **FairRelease** uses the SDK's OwnerOrdered page selection and Rechain dispatch and replay. An independent expectation checks the exact eligible set, each visited ticket against its ordinal, each disposition against the number of earlier uncancelled tickets, and the remaining lots. A restart must leave the full chain unchanged. A due ticket with h predecessors gets a visit by service turn h + 1 in these finite passes.
- **DrainsPass** assumes weak fairness for service once it becomes continuously enabled. Every started pass finishes visiting its frozen tickets, even when the book runs dry. Getting a turn can mean resting or cancellation. The model makes no promise that a pass starts or that a bid fills.

| Witnesses | Required example |
|---|---|
| NeverWebLow, NeverWebHigh, NeverApiLow, NeverApiHigh | Four channel and tier combinations. With equal acceptance times the first ticket fills, the second rests, and a ticket at the exact dispatch cutoff remains staged. |
| NeverInternalLast | Both users fill before an eligible internal bid when only two lots are available. |
| NeverHeadExit | The first ticket cancels before service and the second gets the sole lot. |
| NeverResumed | Visit the first bid, admit a later ticket, replay on restart, then fill the second. Both ineligible orders remain staged. |
| NeverNoDepth | After one fill, a later arrival and restart, the two other eligible limits both rest without waiting for liquidity. |

The controls restore tier priority, favor the API, admit a ticket exactly at dispatch, append a later arrival to the frozen set, ignore cancellation, lose the last action during replay or stop servicing an empty book. The last fault violates completion while preserving ticket order.

**Limits.** The claim starts with admission order fixed. Differences in latency, funding, admission quotas, volume incentives and access to information can still affect outcomes. The model assumes a valid price and cancellation verdict. It excludes market orders, fallback races, additional waves of work, repricing during a pass, producer selection, application code, wallet balances and installed recovery. It establishes neither equal access nor strategy-proofness. See the [application plan](../verification.toml) and [trade model](../trade/SealedTrade.tla) for related checks.
