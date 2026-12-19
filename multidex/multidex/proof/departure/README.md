# Leaving with a live wallet bid

[Departure.tla](Departure.tla) tests a proposed opt-in expiry and cancellation recovery for [J-09](../../../MULTIDEX.md#26-journey-acceptance-checks-for-rsx). A trader needs to know when further fills become impossible, what happened before that point and when a reservation actually becomes spendable.

## Reference and proposed policy

The reference [single sweep](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L14284-L14333) disarms the wallet timer and [tries to cancel](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L14176-L14230). A [fetch in flight](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L733-L739) can keep the bid committed. [A manual cancellation](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L18051-L18069) can refresh the switch even if cancellation then fails.

For this RSX fixture the owner chooses an absolute five-second wallet expiry when placing the bid. Bind it before the later price dispatch. The trader cannot shorten that deadline after seeing a price. Ordinary manual cancellation still observes the commitment lock. A refusal, status retry, poll or logout never resets the deadline. The rule covers the original bid and its resting remainder. Existing orders outside this fixture would keep their original policy. Pool orders, protective exits, LP work and renewal of a rolling timer need separate decisions.

| At the venue | What the player can conclude |
|---|---|
| The order is sealed at 0 s. The venue dispatches at 1 s. | The 2 SOL bid holds 202.202 of 250 ICPUSD. Logout clears the private view. The order can still fill. |
| A cancellation at 3 s is refused during that fetch, and the reply is lost. | Show “Cancellation unconfirmed”. An old poll cannot clear this warning. The order may still fill. |
| A qualifying callback at 4 s buys 1 SOL at 100. | A status check finds the resting unit. It cannot issue a new cancellation. If a separate cancellation had succeeded after the fill, the receipt would show 1 filled and 1 cancelled. |
| The callback or an incoming seller reaches the bid at 5 s or later. | Expire the remainder before matching. The same guard applies at the 15 s fallback even if the timer never ran. |
| No matching turn services the expired order. | The hold may remain until timer service. Do not promise available cash before the exchange records release. |

## Claims and limits

The model uses ICClock, ICRules, ICIngress and Rechain. It starts at the accepted order. The caller, venue and request identity are fixed. One manual cancellation can lose a success or refusal after the server has processed it. Reconciliation assumes a definitive owner read and retrieval of the same outstanding key after sign-in. It models the current receipt, abstracting the decision store and request transport before processing. The pending warning and terminal receipts are checked. Intermediate quotes and balances displayed by a real client can lag.

**ExitSafety** checks the original deadline, time and role of each fill, quantities, a single release of the staging hold, exact balances and replay. A stale response must leave the pending warning intact. The actor can rebuild from its initial accepted bid and intact action log once. The clock, outstanding call, timer flag and cancellation metadata survive by assumption. A handoff between different owners, a lost durable key, a restart during an individual atomic commit and a platform upgrade are outside scope.

The first seller lot at 100 leaves the buyer with 149.90 ICPUSD and 1 SOL. If a seller then takes the resting bid at 101 before expiry, the buyer pays the L0 maker fee and ends with 48.84950 and 2 SOL. The seller receives 200.84900 in total and each fee account receives 0.15075. All amounts in the model are exact in units of 0.00001 ICPUSD. The two seller lots belong to one wallet. There are no independent withdrawals or other bids.

**ExitProgress** requires that the order eventually closes under weak fairness for advancing the venue clock and servicing a due timer. Time classes are 0, 1, 3, 4, 5 and 15 seconds. The claim assumes no fair callback, trade, fallback or reconnection. There is no service latency bound.

The witnesses cover both sides of the five-second boundary, offline trading, a late callback, an overdue fallback, manual cancellation with and without a locked fetch, full execution, and lost-reply recovery after logout, return and replay. Six safety controls disarm while skipping the locked order, fill after expiry, refresh on refusal, add a second refund, let a stale poll clear uncertainty or reissue a refused cancel. Disabling timer service separately refutes the progress claim.

Run the [workspace plan](../verification.toml) with the pinned JAR and commands in the [project guide](../../README.md#reproduce-the-checks). Inspect the departure witnesses and controls separately from the original single-order model.
