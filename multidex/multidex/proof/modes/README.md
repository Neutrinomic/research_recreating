# Open play and ranked rounds

[Modes.tla](Modes.tla) checks the boundary between the two [play policies](../../../SAFETY_AND_FAIRNESS.md#4-what-should-the-leaderboard-reward). A player can claim 250 simulated ICPUSD in open play independently of enrollment. Joining an upcoming ranked round grants no spending power until its start. The start credits an enrolled player exactly 250. Missing enrollment leaves the player outside that round.

Each mode accepts a placement with the same numeric client key 7. Reserving 101.101 in one mode or cancelling it must preserve the other mode's receipt and reservation. A ranked player can retire 100 once, leaving 150 in the wallet and 100 outside trading. With the bid held, 48.899 remains free. Importing money from open play is forbidden. No retirement increases open cash. The [standings check](../standings/README.md) separately covers the score.

## Observable outcomes

| Witness | Required behavior |
|---|---|
| NeverOverlap | Both holds survive a ranked retirement and refused import. |
| NeverDuplicate | A retry cannot reopen a cancelled order after both books record the same numeric key. |
| NeverLateCancel | After a round-one bid and rollover, reject its delayed cancellation while round two and open play both have a live bid. |
| NeverNoJoin | Joining after the round starts cannot grant funds. |
| NeverRollback | An IC cancellation turn traps and both reservations survive. |
| NeverRollover | Changing the ranked round preserves a live open-play bid. |
| NeverRepeatClaim | Repeating the open grant preserves both bids and grants. |
| NeverRepeatExit | Repeating retirement does not remove another 100. |
| NeverRepeatStart | Repeating a ranked start never replenishes retired funds. |

The frame check compares every actual post-image after ICRules.Commit with independent expected fields and the entire untouched opposite book. Five controls share a placement key across modes, ignore the generation, grant twice, clear both reservations or allow a ranked import. Each must violate ModeIsolation. The [workspace plan](../verification.toml) records the configurations and witness names. In full TLC logs, inspect the book and note fields of the shared Step transition.

## Limits

One authenticated owner, one authorized manager, a single open epoch and two ranked rounds. Grant, retirement and order amounts are fixed. The model assumes correct caller authentication, a durable generation and one atomic rollover after a prior bid. That transition stands for closing the book and resetting it, without modeling final valuation or the operator protocol. It checks safety and possible paths. It does not cover fills, leaderboard publication, external token transfers, asynchronous claim delivery, multiple asset classes, upgrades or eventual completion. Installed behavior requires separate checks.
