-------------------------- MODULE RecoveryReview --------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES kind, hint, phase, issue, calls, sends, credited
vars == <<kind,hint,phase,issue,calls,sends,credited>>

Returns == {"ReturnPair","ReturnForeign"}
Evidence == {"PairBlock","ForeignBlock","OperationBlock"}
Fresh == issue = "None"
Valid == hint = "Zero" \/ (hint = "Lookup" /\ kind # "PairBlock")
Init ==
    /\ kind \in Returns \cup Evidence
    /\ hint \in IF kind \in Returns THEN {"None"}
               ELSE IF kind = "PairBlock" THEN {"Zero","Other"}
               ELSE {"Zero","Other","Lookup"}
    /\ phase = "Review" /\ issue = "None"
    /\ calls = 0 /\ sends = 0 /\ credited = FALSE

\* The first confirmation consumes the reviewed object before any await.
Confirm ==
    /\ phase = "Review" /\ phase' = "Checking"
    /\ UNCHANGED <<kind,hint,issue,calls,sends,credited>>
Change ==
    /\ phase = "Checking" /\ Fresh
    /\ issue' \in {"WrongPool","WrongOwner","EditedTerms","NewEntry","Invalidated"}
    /\ UNCHANGED <<kind,hint,phase,calls,sends,credited>>
Dispatch ==
    /\ phase = "Checking"
    /\ LET allowed == Fresh \/ (Fault = "Switch" /\ issue = "WrongPool")
                             \/ (Fault = "Stale" /\ issue = "Invalidated")
       IN /\ phase' = IF allowed THEN "Waiting" ELSE "Rejected"
          /\ calls' = IF allowed THEN 1 ELSE 0
          /\ sends' = IF allowed /\ kind \in Returns THEN 1 ELSE 0
    /\ UNCHANGED <<kind,hint,issue,credited>>

\* Only the original canister checks a hint against an honest ledger or
\* archive. A lost response keeps the outcome open until the next query.
Observe ==
    /\ phase = "Waiting"
    /\ phase' \in {"Observed","Unknown"}
    /\ credited' = (phase' = "Observed" /\ (kind \in Returns \/ Valid \/ Fault = "Hint"))
    /\ UNCHANGED <<kind,hint,issue,calls,sends>>
Repeat ==
    /\ phase \in {"Waiting","Unknown","Observed"} /\ calls = 1
    /\ Fault = "Replay" /\ calls' = 2
    /\ UNCHANGED <<kind,hint,phase,issue,sends,credited>>
Next == Confirm \/ Change \/ Dispatch \/ Observe \/ Repeat \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

OneReview ==
    /\ calls <= 1 /\ (calls > 0 => Fresh)
    /\ sends = IF kind \in Returns THEN calls ELSE 0
    /\ (credited => phase = "Observed" /\ (kind \in Returns \/ Valid))
NeverReturn == ~(kind = "ReturnPair" /\ credited)
NeverForeign == ~(kind = "ReturnForeign" /\ phase = "Unknown")
NeverZero == ~(kind = "OperationBlock" /\ hint = "Zero" /\ credited)
NeverWrong == ~(kind = "PairBlock" /\ hint = "Other" /\ phase = "Observed" /\ ~credited)
NeverLookup == ~(kind = "ForeignBlock" /\ hint = "Lookup" /\ credited)
NeverSwitch == ~(issue = "WrongPool" /\ phase = "Rejected")
NeverStale == ~(issue = "Invalidated" /\ phase = "Rejected")
============================================================================
