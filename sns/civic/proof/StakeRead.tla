---------------------------- MODULE StakeRead ----------------------------
EXTENDS Integers, FiniteSets
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES calls, book, vault, event
vars == <<calls, book, vault, event>>
\* Three competing requests by the same initially inactive owner.
Ids == 1..3
Minimum(i) == IF i = 1 THEN 3 ELSE 2
Idle == book.lock = 0 /\ book.stake = 0 /\ book.hold = 0
Init ==
    /\ calls = [i \in Ids |-> [stage |-> "Unused", preview |-> -1, verified |-> -1]]
    /\ vault \in 0..3
    /\ book = [lock |-> 0, stake |-> 0, hold |-> 0, writes |-> 0, paid |-> 0]
    /\ event = "Init"

\* A preview is a possibly outdated rejection filter. It has no
\* authority over the vault and takes no nonce or history slot.
Preview(i) ==
    /\ Idle /\ calls[i].stage = "Unused"
    /\ calls' = [calls EXCEPT ![i].stage = "Quoted", ![i].preview = vault]
    /\ UNCHANGED <<book, vault, event>>

Acquire(i) ==
    /\ calls[i].stage = "Quoted"
    /\ LET enough == calls[i].preview >= Minimum(i)
           take == Idle /\ (enough \/ Fault = "EmptyWrites")
           update == [book EXCEPT !.lock = i, !.writes = @ + 1]
       IN /\ book' = IC!Commit(book, update, take, TRUE)
          /\ calls' = [calls EXCEPT ![i].stage = IF take THEN "Reading" ELSE "Refused"]
          /\ event' = IF ~enough THEN "Low" ELSE IF ~take THEN "Busy" ELSE "Reading"
    /\ UNCHANGED vault

Sample(i) ==
    /\ calls[i].stage = "Reading" /\ calls[i].verified = -1
    /\ calls' = [calls EXCEPT ![i].verified = vault]
    /\ UNCHANGED <<book, vault, event>>

\* A stalled read can be replaced after its lease. The old callback may
\* still arrive. Release cannot replace an outstanding payment.
Expire(i) ==
    /\ book.lock = i
    /\ book' = [book EXCEPT !.lock = 0, !.writes = @ + 1]
    /\ event' = "Expired" /\ UNCHANGED <<calls, vault>>

Return(i) ==
    /\ calls[i].stage = "Reading" /\ calls[i].verified # -1
    /\ LET amount == IF Fault = "TrustPreview" THEN calls[i].preview ELSE calls[i].verified
           own == book.lock = i \/ Fault = "WrongNonce"
           ok == amount >= Minimum(i)
           update == [book EXCEPT !.lock = 0, !.writes = @ + 1,
                        !.stake = IF i = 1 /\ ok THEN amount ELSE @,
                        !.hold = IF i # 1 /\ ok THEN amount ELSE @]
       IN /\ book' = IC!Commit(book, update, own, TRUE)
          /\ event' = IF ~own THEN "Stale" ELSE IF ~ok THEN "LowAgain"
                      ELSE IF i = 1 THEN "Claimed" ELSE "Reserved"
    /\ calls' = [calls EXCEPT ![i].stage = "Done"]
    /\ UNCHANGED vault

Settle ==
    /\ book.hold > 0
    /\ vault' = vault - book.hold
    /\ book' = [book EXCEPT !.hold = 0, !.writes = @ + 1, !.paid = @ + 1]
    /\ event' = "Paid" /\ UNCHANGED calls

Next == \/ \E i \in Ids : Preview(i) \/ Acquire(i) \/ Sample(i) \/ Expire(i) \/ Return(i)
        \/ Settle \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* A qualifying read uses a start and a terminal record. A paid refund has a third.
Starts == {i \in Ids : calls[i].stage \in {"Reading","Done"} /\ calls[i].preview >= Minimum(i)}
StakeReadSafe ==
    /\ book.stake + book.hold <= vault /\ book.paid <= 1
    /\ book.writes = 2 * Cardinality(Starts) - (IF book.lock = 0 THEN 0 ELSE 1) + book.paid
    /\ (book.lock # 0 => calls[book.lock].stage = "Reading" /\ book.stake + book.hold = 0)
    /\ (book.hold > 0 => book.hold >= 2 /\ book.stake = 0)
    /\ (book.stake > 0 => book.stake >= 3)

NeverLow == ~(event = "Low" /\ book.writes = 0)
NeverClaim == event # "Claimed"
NeverPaid == event # "Paid"
NeverBusy == event # "Busy"
NeverStale == ~(event = "Stale" /\ book.lock # 0)
NeverReread == ~(event = "LowAgain" /\ vault = 0 /\ book.writes = 5)
=============================================================================
