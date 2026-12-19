# Two-ledger custody through settlement

[Custody.tla](Custody.tla) instantiates the IC target's ICRCLedger and ICRules. This is a specification of real-token liabilities. Numerical labels stand for pinned principals, subaccounts and timestamps. No network calls are made. Both ledgers assign block zero. Credits are distinct because evidence is scoped to the ledger. Only the exact inbound request may be booked.

Bob transfers 1,000 base atoms and Alice transfers 250,000 quote atoms to their respective reserves, paying one additional atom each on their own ledgers. These are net deposits at the reserve boundary. The [inbound model](../deposit/README.md) separately covers collection and its sweep fee. [Approval](../allowance/README.md) covers delegated pulls. The pair uses three decimals so the worked trade is exact.

| Step | Alice free quote | Alice held quote | Alice base claim | Bob quote claim | Quote fee accounts |
|---|---:|---:|---:|---:|---:|
| Credited | 250000 | 0 | 0 | 0 | 0 |
| Both orders accepted | 47798 | 202202 | 0 | 0 | 0 |
| One fill | 48799 | 101101 | 1000 | 99950 | 75 + 75 |
| Cancel remainder | 149900 | 0 | 1000 | 99950 | 75 + 75 |

The buyer and seller may reserve their respective new assets and withdraw independently before or after cancelling the bid. On successful payouts their external recipients receive 999 base atoms and 99,949 quote atoms after the two ledger fees. The exchange retains zero base atoms and 150,050 quote atoms. If a reply is lost, the user's withdrawal remains unavailable even if the transfer has committed. An unknown transfer also has a branch in which no debit has occurred. The local program cannot tell the difference without evidence.

The invariant is checked for **each** ledger. Custody plus already executed but locally unresolved withdrawals equals free, order-held, earned, withdrawal-held, received but unassigned and protocol amounts. The missing reply term is a proof observation of the external system. It never authorizes a credit. The model additionally checks that actual custody covers every non-withdrawal item, the original recipient gets the agreed amount, a paused book cannot fill and callback traps never rewind the ledger.

The ten witnesses exercise both payouts, two lost replies, different outcomes at the peers, upgrading with a missing reply, reconciliation during pause, a duplicate reply, a trapped callback, one locally cancelled payout, a reverted fill and exit while paused. Eight controls respectively misroute a deposit, reuse it, leak one fee atom, fill during pause, omit the withdrawal fee, refund an ambiguous send, discard locks on upgrade and grant unbacked quote.

This finite composition abstracts exact ledger history, all identities, a pause and an upgrade. Recovery uses the same dated payload within the ledger's configured deduplication interval. Local cancellation of a payout is allowed only before dispatch. The [withdrawal model](../withdrawal/README.md) adds expiry, fee changes and proof of absence. There is no progress guarantee for unavailable history or a stopped ledger. The model makes no claim about deployed code, real asset admission, multiple fills, nonstandard ledgers or shared reserve lending.
