# Recovery for an inactive customer

An overdue ICRC-2 pull or payout can occupy one of eight unresolved slots. The controller may list overdue owner and key pairs and advance one history page per request. The controller supplies no amount, recipient, outcome, cursor, block, fee or ledger. Both entry points run the [same scanner](../../exchange/src/recovery.rs). No new transfer or approval is authorized. The controller and customer must still be eligible at callback time. Customer keys remain scoped to their original owner.

[Rescue.tla](Rescue.tla) checks admission, loss of controller status while awaiting the ledger, isolation of a second owner with the same numeric key, and a competing final posting. The result of block classification is an input to this model. The [ordered recovery model](../../exchange/proof/recovery/ExitRecovery.tla) checks the prefix and payment decisions separately. A gap must retain the lock. The intervention cannot make an unavailable archive respond or force the controller to act.

The [installed case](../pull-recovery.mjs) exercises both owners under a pause and tests archive downtime. Reproduce the bounded IC checks with `python3 verification/auxiliary.py FRESH --check` from the repository root.
