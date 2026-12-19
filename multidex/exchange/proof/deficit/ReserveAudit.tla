----------------------------- MODULE ReserveAudit -----------------------------
EXTENDS Integers, Sequences
IC == INSTANCE ICRules
L == INSTANCE ICRCLedger
CONSTANT Fault
VARIABLES opening, ledger, tx, revision, paused, audit, short, probe
vars == <<opening, ledger, tx, revision, paused, audit, short, probe>>

\* One external ledger. Only the exchange reserve backs local liabilities.
X == L!Account("exchange", L!None)
A == L!Account("alice", L!None)
B == L!Account("bob", L!None)
D == L!Account("donor", L!None)
Policy == L!Policy(1, 10, 0, FALSE)
Initial(n) ==
    LET keys == {L!Key(a) : a \in {X, A, B, D}}
        b == [k \in keys |-> CASE k = L!Key(X) -> n
                              [] k = L!Key(B) -> 1
                              [] k = L!Key(D) -> 81
                              [] OTHER -> 0]
    IN L!Apply(L!Start(b), Policy, 0, B.owner,
               L!Approve(B.sub, X, 21, 0, 9, 1, 3, 0)).state
Payout == L!Transfer(X.sub, A, 20, 1, 4, 0)
Bal(a) == ledger.balances[L!Key(a)]
Paid == Bal(A) = 20
Incoming == Bal(D) = 0
Liability == tx.free + tx.locked
InFlight == tx.status \in {2,3}
ExpiredView == audit.rev # revision

Init ==
    /\ opening \in {20, 78, 79, 99, 100} /\ ledger = Initial(opening)
    /\ tx = [status |-> 1, attempts |-> 0, reply |-> "idle",
             free |-> 70, locked |-> 30, order |-> TRUE, cancelPaused |-> FALSE, postPaused |-> FALSE]
    /\ revision = 0 /\ paused = FALSE /\ short = 0 /\ probe = "none"
    /\ audit = [phase |-> "idle", rev |-> 0, floor |-> 0, balance |-> 0]

\* One read may span several exchange turns. Unsent status 1 cannot
\* explain a reserve difference. The fee leaves custody with the payment.
StartAudit ==
    /\ audit.phase = "idle"
    /\ LET pending == (InFlight /\ (Fault # "unknown" \/ tx.status # 3))
                      \/ (Fault = "prepared" /\ tx.status = 1)
           gross == IF Fault = "net" THEN 20 ELSE 21
       IN audit' = [phase |-> "sent", rev |-> revision, balance |-> 0,
                    floor |-> Liability - (IF pending THEN gross ELSE 0)]
    /\ UNCHANGED <<opening, ledger, tx, revision, paused, short, probe>>
ReadBalance ==
    /\ audit.phase = "sent"
    /\ audit' = [audit EXCEPT !.phase = "reply", !.balance = Bal(X)]
    /\ UNCHANGED <<opening, ledger, tx, revision, paused, short, probe>>
FinishAudit ==
    /\ audit.phase = "reply"
    /\ LET stale == ExpiredView /\ Fault # "stale"
           below == audit.balance < audit.floor
           next == IF stale THEN paused ELSE below \/ (paused /\ Fault # "resume")
           \* Independent rule from the four possible custody situations.
           \* Only a prepared or definitively refused ticket needs all 100.
           required == IF tx.status \in {1,5} THEN 100 ELSE 79
           freeze == ~ExpiredView /\ audit.balance < required
           label == IF ExpiredView THEN "stale"
                    ELSE IF freeze THEN "deficit"
                    ELSE IF audit.balance = required THEN "equal" ELSE "above"
       IN /\ paused' = IC!Commit(paused, next, TRUE, TRUE)
          /\ audit' = [audit EXCEPT !.phase =
                    IF paused' # (paused \/ freeze) THEN "bad" ELSE label]
    /\ UNCHANGED <<opening, ledger, tx, revision, short, probe>>

\* A separate incoming transfer can offset a shortfall without a local
\* posting or a revision change. Balance equality never posts any credit.
Offset ==
    /\ opening = 20 /\ ~Incoming
    /\ ledger' = L!Apply(ledger, Policy, 0, D.owner,
                         L!Transfer(D.sub, X, 80, 1, 6, 0)).state
    /\ UNCHANGED <<opening, tx, revision, paused, audit, short, probe>>

\* Payout status 1 prepared, 2 sent, 3 unknown, 4 posted, 5 refused.
Send ==
    /\ tx.status \in {1,3} /\ tx.attempts < 2
    /\ tx' = [tx EXCEPT !.status = 2, !.attempts = @ + 1, !.reply = "sent"]
    /\ revision' = revision + 1
    /\ UNCHANGED <<opening, ledger, paused, audit, short, probe>>
Execute ==
    /\ tx.reply = "sent"
    /\ LET result == L!Apply(ledger, Policy, 0, X.owner, Payout)
       IN /\ ledger' = result.state /\ tx' = [tx EXCEPT !.reply = result.status]
    /\ UNCHANGED <<opening, revision, paused, audit, short, probe>>
Unknown ==
    /\ tx.status = 2
    /\ tx' = [tx EXCEPT !.status = 3, !.reply = "idle"]
    /\ revision' = revision + 1
    /\ UNCHANGED <<opening, ledger, paused, audit, short, probe>>
Insufficient ==
    /\ tx.status = 2 /\ tx.reply = "InsufficientFunds"
    /\ LET first == tx.attempts = 1
           release == first \/ Fault = "unlock"
       IN /\ tx' = [tx EXCEPT !.status = IF first THEN 5 ELSE 3,
                     !.reply = "idle", !.free = IF release THEN @ + 21 ELSE @,
                     !.locked = IF release THEN @ - 21 ELSE @]
          /\ paused' = (paused \/ first \/ Fault # "retry")
    /\ short' = tx.attempts /\ revision' = revision + 1
    /\ UNCHANGED <<opening, ledger, audit, probe>>
Reconcile ==
    /\ InFlight /\ Paid
    /\ tx' = [tx EXCEPT !.status = 4, !.postPaused = paused, !.reply = "idle", !.locked = @ - 21]
    /\ revision' = revision + 1
    /\ UNCHANGED <<opening, ledger, paused, audit, short, probe>>
Cancel ==
    /\ tx.order
    /\ tx' = [tx EXCEPT !.order = FALSE, !.cancelPaused = paused, !.free = @ + 9, !.locked = @ - 9]
    /\ revision' = revision + 1
    /\ UNCHANGED <<opening, ledger, paused, audit, short, probe>>

\* A customer pull with sufficient allowance but an empty source should
\* not pause the exchange. A new spot entry probes the shared pause gate.
CustomerPull ==
    /\ probe = "none" /\ ~paused
    /\ LET result == L!Apply(ledger, Policy, 0, X.owner,
                             L!TransferFrom(X.sub, B, X, 20, 1, 5, 0))
       IN /\ result.status = "InsufficientFunds" /\ ledger' = result.state
    /\ paused' = (Fault = "customer") /\ probe' = "customer"
    /\ UNCHANGED <<opening, tx, revision, audit, short>>
NewRisk ==
    /\ probe = "none"
    /\ LET admitted == ~paused \/ Fault = "risk"
       IN /\ tx' = IF admitted THEN [tx EXCEPT !.free = @ - 1, !.locked = @ + 1] ELSE tx
          /\ revision' = IF admitted THEN revision + 1 ELSE revision
    /\ probe' = IF paused THEN "blocked" ELSE "accepted"
    /\ UNCHANGED <<opening, ledger, paused, audit, short>>

Next == StartAudit \/ ReadBalance \/ FinishAudit \/ Offset \/ Send \/ Execute
        \/ Unknown \/ Insufficient \/ Reconcile \/ Cancel \/ CustomerPull
        \/ NewRisk \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

ReserveSafety ==
    /\ audit.phase # "bad"
    /\ paused = (short > 0 \/ audit.phase = "deficit")
    /\ short = 1 => tx.status = 5
    /\ short = 2 => tx.status = 3
    /\ tx.locked = (IF tx.order THEN 9 ELSE 0) + (IF tx.status <= 3 THEN 21 ELSE 0)
                   + (IF probe = "accepted" THEN 1 ELSE 0)
    /\ Liability = (IF tx.status = 4 THEN 79 ELSE 100)
    /\ tx.status = 4 => Paid
    /\ Paid => tx.status \in {2,3,4}
    /\ Bal(A) \in {0,20} /\ Bal(B) = 0 /\ Bal(D) \in {0,81}
    /\ Bal(X) = opening + (IF Incoming THEN 80 ELSE 0) - (IF Paid THEN 21 ELSE 0)

NeverPrepared == ~(audit.phase = "deficit" /\ opening = 99 /\ tx.status = 1)
NeverPaidWaiting == ~(opening = 100 /\ audit.phase = "equal" /\ Paid /\ tx.status = 2
                       /\ audit.balance = 79 /\ audit.rev = revision /\ ~paused)
NeverPaidUnknown == ~(opening = 100 /\ audit.phase = "equal" /\ Paid /\ tx.status = 3
                       /\ audit.balance = 79 /\ audit.rev = revision /\ ~paused)
NeverStale == ~(audit.phase = "stale" /\ audit.balance = 99 /\ audit.floor = 100
                 /\ InFlight /\ ~paused)
NeverFirst == ~(short = 1 /\ paused /\ tx.free = 91)
NeverRetry == ~(short = 2 /\ paused /\ tx.locked = 30)
NeverCustomer == ~(probe = "customer" /\ ~paused)
NeverOffset == ~(Incoming /\ audit.phase = "equal" /\ audit.balance = 100
                  /\ ~paused /\ tx.status = 1 /\ Liability = 100)
NeverStillPaused == ~(Incoming /\ audit.phase = "equal" /\ short = 1 /\ paused
                       /\ audit.balance = 100 /\ audit.rev = revision)
NeverCancel == ~(paused /\ tx.cancelPaused /\ probe = "blocked" /\ short = 2)
NeverReconcile == ~(tx.postPaused /\ tx.status = 4 /\ Paid /\ audit.phase = "deficit"
                     /\ audit.floor = 79 /\ audit.balance = 78 /\ audit.rev < revision)
==============================================================================
