------------------------------ MODULE Paired -------------------------------
EXTENDS Integers
IC == INSTANCE ICRules
CONSTANTS ShortHold, CrossOwner
VARIABLES role, limit, rows, extra, written, reserved, event
vars == <<role, limit, rows, extra, written, reserved, event>>

\* Each role has a separate Funds chain. A member pays fees before
\* disbursement. A buyer gets CIV before collection. Each run has two
\* owners of the same role, a competing ordinary payment and either seven
\* or eight slots left after all other commitments. Each new pair uses
\* one slot immediately and must reserve the other three.
Owners == 1..2
Empty == [stage |-> "Idle", chargedTo |-> 0]
Init ==
    /\ role \in {"Fees", "Fund"} /\ limit \in {7, 8}
    /\ rows = [i \in Owners |-> Empty] /\ extra = "Idle"
    /\ written = 0 /\ reserved = 0 /\ event = "Initial"

\* One recorded Store decision per successful transition. Failed admission
\* must preserve all owners. LostRoom flags a continuation refused even
\* though its prerequisite was admitted and carries a valid receipt.
Record(nextRows, nextExtra, delta, label, admission) ==
    LET remaining == reserved + delta
        ok == remaining >= 0 /\ written + 1 + remaining <= limit
    IN /\ UNCHANGED <<role, limit>>
       /\ rows' = IC!Commit(rows, nextRows, ok, TRUE)
       /\ extra' = IC!Commit(extra, nextExtra, ok, TRUE)
       /\ written' = IC!Commit(written, written+1, ok, TRUE)
       /\ reserved' = IC!Commit(reserved, remaining, ok, TRUE)
       /\ event' = IF ok THEN label ELSE
                   IF admission THEN "Full" ELSE "LostRoom"

Hold(i) ==
    /\ rows[i].stage = "Idle"
    /\ Record([rows EXCEPT ![i].stage = "First"], extra,
              IF ShortHold THEN 1 ELSE 3, "Held", TRUE)

\* Only a conclusive refusal can close a fee debit without a receipt.
\* An unresolved transfer may stutter forever. The payer is fixed across
\* the fee and payout, or across the allocation and escrow collection.
First(i) ==
    /\ rows[i].stage = "First"
    /\ \/ Record([rows EXCEPT ![i].stage = "Ready"], extra, -1, "Verified", FALSE)
       \/ /\ role = "Fees"
          /\ Record([rows EXCEPT ![i].stage = "Released"], extra, -3, "Released", FALSE)

Second(i, owner) ==
    /\ rows[i].stage = "Ready"
    /\ IF owner = i \/ (CrossOwner /\ rows[owner].stage = "Ready")
       THEN Record([rows EXCEPT ![i].stage = "Second", ![i].chargedTo = owner],
                   extra, -1, "Paired", FALSE)
       ELSE /\ UNCHANGED <<role, limit, rows, extra, written, reserved>>
            /\ event' = "WrongOwner"

Finish(i) ==
    /\ rows[i].stage = "Second"
    /\ \E outcome \in IF role = "Fees" THEN {"Paid", "Declined"} ELSE {"Paid"} :
          Record([rows EXCEPT ![i].stage = outcome], extra, -1, outcome, FALSE)

Compete ==
    \/ /\ extra = "Idle" /\ Record(rows, "Held", 1, "Extra", TRUE)
    \/ /\ extra = "Held" /\ Record(rows, "Done", -1, "Closed", FALSE)

Next ==
    \/ \E i \in Owners : Hold(i) \/ First(i) \/ Finish(i) \/ (\E j \in Owners : Second(i,j))
    \/ Compete
    \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Derive both counters independently from the outstanding obligations.
\* The owner check catches a misdirected second debit even when the totals
\* and the number of releases are exactly right.
Due(s) == CASE s = "First" -> 3 [] s = "Ready" -> 2 [] s = "Second" -> 1 [] OTHER -> 0
Used(s) == CASE s = "Idle" -> 0 [] s = "First" -> 1 [] s \in {"Ready","Released"} -> 2
             [] s = "Second" -> 3 [] OTHER -> 4
PairedSafe ==
    /\ event # "LostRoom" /\ written + reserved <= limit /\ reserved >= 0
    /\ reserved = Due(rows[1].stage) + Due(rows[2].stage) + (IF extra = "Held" THEN 1 ELSE 0)
    /\ written = Used(rows[1].stage) + Used(rows[2].stage)
                 + (IF extra = "Idle" THEN 0 ELSE IF extra = "Held" THEN 1 ELSE 2)
    /\ \A i \in Owners :
           rows[i].chargedTo = IF rows[i].stage \in {"Second","Paid","Declined"} THEN i ELSE 0

NeverThreeLeft == ~(event = "Full" /\ limit-written-reserved = 3)
NeverContended == ~(event = "Full" /\ reserved = 6 /\ written = 2)
NeverWrongOwner == ~(event = "WrongOwner" /\ reserved = 4 /\ written = 4)
NeverReleased == ~(event = "Extra" /\ rows[1].stage = "Released" /\ rows[2].stage = "First")
NeverDeclined == ~(event = "Declined" /\ written = 8 /\ reserved = 0)
NeverPaidOut == ~(role = "Fees" /\ \A i \in Owners : rows[i].stage = "Paid")
NeverSwept == ~(role = "Fund" /\ \A i \in Owners : rows[i].stage = "Paid")
=============================================================================
