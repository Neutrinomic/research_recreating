------------------------------ MODULE Rescue ------------------------------
EXTENDS Integers
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES caller, authorized, eligible, receipt, reply, other, submitted, phase
vars == <<caller,authorized,eligible,receipt,reply,other,submitted,phase>>
\* Two owners use key 501 concurrently. The owner selected for the scan
\* has one unresolved exchange send. "other" is the untouched namesake.
\* History classification is supplied by ExitRecovery, not by the caller.
Init ==
    /\ caller \in {"controller","owner","stranger"}
    /\ authorized = (caller = "controller")
    /\ eligible \in BOOLEAN
    /\ receipt = "locked" /\ other = "locked" /\ submitted = 1
    /\ reply \in {"gap","prefix","paid","absent"} /\ phase = "ready"
Start ==
    /\ phase = "ready"
    /\ (caller = "owner" \/ authorized \/ Fault = "caller")
    /\ (eligible \/ Fault = "early")
    /\ phase' = "waiting"
    /\ UNCHANGED <<caller,authorized,eligible,receipt,reply,other,submitted>>
Revoke ==
    /\ phase = "waiting" /\ authorized
    /\ authorized' = FALSE
    /\ UNCHANGED <<caller,eligible,receipt,reply,other,submitted,phase>>
Concurrent ==
    /\ phase = "waiting" /\ receipt = "locked" /\ reply = "prefix"
    /\ receipt' = "posted"
    /\ UNCHANGED <<caller,eligible,authorized,reply,other,submitted,phase>>
Finish ==
    /\ phase = "waiting"
    /\ LET allowed == caller = "owner" \/ authorized \/ Fault = "revoked"
           fresh == receipt = "locked" \/ Fault = "race"
           update == allowed /\ fresh
           result == CASE reply = "paid" -> "posted"
                        [] reply = "absent" -> "released"
                        [] reply = "prefix" -> "progress"
                        [] OTHER -> IF Fault = "guess" THEN "released" ELSE receipt
       IN /\ receipt' = IC!Commit(receipt,result,update,TRUE)
          /\ other' = IF update /\ Fault = "key" THEN result ELSE other
          /\ submitted' = IF update /\ Fault = "retry" THEN 2 ELSE submitted
          /\ phase' = IF receipt = "posted" THEN "raced" ELSE "done"
    /\ UNCHANGED <<caller,eligible,authorized,reply>>
Next == Start \/ Revoke \/ Concurrent \/ Finish \/ UNCHANGED vars
RescueSafety ==
    /\ other = "locked" /\ submitted = 1
    /\ phase # "ready" => eligible /\ caller # "stranger"
    /\ phase = "raced" => receipt = "posted"
    /\ phase = "done" /\ caller = "controller" /\ ~authorized => receipt = "locked"
    /\ receipt = "released" => reply = "absent"
    /\ receipt = "progress" => reply = "prefix"
NeverPaid == ~(caller = "controller" /\ phase = "done" /\ receipt = "posted")
NeverAbsent == ~(caller = "controller" /\ phase = "done" /\ receipt = "released")
NeverRevoked == ~(caller = "controller" /\ phase = "done" /\ ~authorized /\ receipt = "locked")
NeverRace == ~(caller = "controller" /\ phase = "raced" /\ receipt = "posted")
NeverOwner == ~(caller = "owner" /\ phase = "done" /\ receipt = "progress")
===========================================================================
