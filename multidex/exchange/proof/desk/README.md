# Desk review and payment recovery

[Desk.tla](Desk.tla) checks one proposed user journey. The exchange can remain available while the selected ledger fails to return a wallet balance. An unavailable wallet is distinct from a confirmed zero. Neither a cached amount nor a synthetic zero can replace the missing result.

Alice has 100 exchange units including 9 held for an open order. A withdrawal of 20 plus 1 fee locks 21 more, leaving 70 free while the outcome is uncertain. Reading status cannot send another payment or return the 21. Cancelling just the open order restores 9, leaving 79 free. The same pending request blocks another payment or approval across Alice’s assets. Bo has a separate session and a genuine zero wallet balance. His request gate is independent of Alice’s unresolved work.

| Exercise | Expected outcome |
|---|---|
| Go back, switch caller, switch token or return under a new epoch | Old confirmation cannot send. An earlier wallet response cannot overwrite a newer amount, including on return to the original principal. |
| Let the exchange snapshot go stale, reach 90 seconds or reach an earlier user deadline | Require a new review. Equality closes the review. |
| Lose the wallet read after showing 50 | Display unavailable. Stop both approval and withdrawal confirmations on this ledger. When exchange data is current, an otherwise eligible local order can still reserve one unit. |
| Select an available second ledger after a failed read | A fresh review can authorize a different withdrawal if the caller has no unresolved request. |
| Lose a submitted withdrawal response and then the ledger read | Check status and cancel the unrelated order while the original 21 stays locked. |

The controls substitute zero, reuse the cache, accept an old balance, ignore the review scope, age, exchange freshness or wallet outage, send without confirmation, release funds or resend on status, or restrict the pending guard to only one asset.

**Bounds.** One reviewed approval or payout, one tab, two identities and two assets, one delayed balance read and at most one outstanding payment. Time samples are 0, 40 and 90 seconds with deadlines of 40 or 100 seconds. An unavailable read uses a sentinel in the model only. The pending key and review terms are assumed intact. IC call uncertainty and local cancellation are explicit. The model stops before authoritative payment reconciliation. It checks safety and possible actions, without asserting delivery, browser behavior, preservation across reinstall, ledger accounting or multi-tab coordination.
