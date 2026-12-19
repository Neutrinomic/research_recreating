# Reserve audit and new-risk pause

[ReserveAudit.tla](ReserveAudit.tla) checks one external ICRC reserve against 100 atoms of local obligations. The owner has 70 free and 30 held. An open order holds 9 and a prepared payout locks 20 plus the 1-atom ledger fee.

An authenticated operator captures the liability floor and exchange revision before requesting the balance. A different revision on return invalidates the comparison. The following floors apply on an unchanged revision.

| Payout state | Liability | Maximum unresolved gross debit | Freeze below |
|---|---:|---:|---:|
| Prepared or definitively refused | 100 | 0 | 100 |
| Dispatched or uncertain | 100 | 21 | 79 |
| Posted | 79 | 0 | 79 |

The independent check uses the expected floors directly. If 21 left a reserve of 100 before posting, a balance of 79 is consistent. A balance of 78 proves a shortfall even allowing for that unresolved debit. Any previously paid transfer needs separate confirmation. An unrelated incoming transfer can raise 20 to 100 without restoring complete attribution. It creates no customer credit and cannot clear an existing pause.

An observed payout `InsufficientFunds` pauses new risk immediately. A first, definitive refusal releases the 21 once. The same response to a retry leaves all 21 locked because an earlier attempt remains uncertain. A pull refused for insufficient **customer** funds leaves the exchange unpaused. During a pause no new spot hold can enter. Cancelling an existing order and reconciling an already paid payout remain possible.

The controls incorrectly subtract a prepared payment, omit its fee or unknown status, trust a stale revision, resume automatically, release an uncertain payout, miss the second-attempt pause, pause on a customer shortfall or admit new risk while paused. Each must violate `ReserveSafety`.

**Bounds.** One operator read, one fee-burning ledger, one payout and retry, one optional uncredited transfer and one customer or spot-entry probe. A missing first reply can follow a dropped call or peer execution. Evidence for posting is assumed authentic. The design assumes controller-only resumption outside the trace. There is no guarantee of audit frequency, detection of an offset shortfall, progress or implementation correspondence.
