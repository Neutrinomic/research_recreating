# Play funding across a season change

[Seasons.tla](Seasons.tla) checks the Bridge and exchange design for F-03 and part of F-05 in [§3](../../../MULTIDEX.md#3-admission-funding-and-seasons). The reference uses cumulative admission and credit counters. The proposed port adds an epoch check to both requests and replies. The separate [funding model](../funding/Funding.tla) covers a simulated ICRC peer.

## What the check exercises

One verified player deposits 7 units, then 3. The Bridge writes the pending amount before calling the exchange. A missing callback can leave an applied reservation or a refused attempt. An authoritative lookup confirms the former and removes the unadmitted suffix in the latter. The model uses the SDK's `ICRules!Commit` for callback rollback. A successful credit with a lost reply permits a later presentation of all 10 units. Only 3 more reach the wallet.

A second starting state has 7 confirmed legacy units with no reservation. The player deposits 3 new units at 1 each. The pending hint protects all 3 while the 7 are claimed. A fresh mark of 2 consumes the remaining 14 of the scaled cap of 17. A mark of 3 or an unavailable mark refuses the legacy claim. A covered claim needs no fresh mark. A malformed claim presenting 1 unit against a larger new delta must also fail.

`SeasonFunding` compares the two peers' counters, wallet, held units and allowance against independent conservation equations. The checks require 13 reachable outcomes. Five controls deliberately credit the entire overlapping amount, spend pending units, admit an old claim or accept an old reply for an identical new request either before or after a new credit. Even when the current wallet already covers that reply, an earlier epoch must leave the Bridge record and phase alone. Each must produce a noninitial counterexample to the same invariant.

## Bounds and assumptions

- One authenticated key and one outstanding operation at a time. The 3 units may remain pending while the earlier 7 are claimed. Confirmation reads a stable reservation after remote execution has ended. A status lookup while a call can still commit needs additional fencing.
- A busy wipe arms a fence and retries after the live operation ends. One successful coordinated rollover resets both peers. A captured successful request may recur before or after rollover. A captured claim reply can race an identical new request.
- Here the season identifies the funding epoch. A same-season exchange reset changes the venue generation while preserving the funding counters and cash. This check covers only full season rollover.
- Concurrent Bridge operations, partial wipes, price arithmetic, cross-asset allowance contention, clocks, transport delivery, upgrades and eventual recovery remain outside these finite histories. This is design evidence only.
