--------------------------- MODULE DispatchResult ---------------------------
EXTENDS Naturals
CONSTANT Bug
VARIABLES response, effect, result, earlier
v == <<response,effect,result,earlier>>
Init ==
    /\ response \in {"Clean","Timeout","Malformed","Trap","Paid","Refused","Duplicate"}
    /\ earlier \in BOOLEAN
    /\ effect \in BOOLEAN
    /\ (response \in {"Clean","Refused"} => ~effect)
    /\ (response="Paid" => effect)
    /\ result="Reserved"
Finish ==
    /\ result="Reserved"
    /\ result'=IF earlier /\ Bug # "Forget" THEN "Unknown"
         ELSE CASE response="Paid" -> "Paid"
              [] response \in {"Clean","Refused"} -> "Released"
              [] response=Bug -> "Released"
              [] OTHER -> "Unknown"
    /\ UNCHANGED <<response,effect,earlier>>
Next == Finish \/ UNCHANGED v
Spec == Init /\ [][Next]_v
Proof ==
    /\ (result="Released" => (~effect /\ ~earlier /\ response \in {"Clean","Refused"}))
    /\ (result="Paid" => effect)
NeverClean == ~(response="Clean" /\ result="Released")
NeverEarlier == ~(earlier /\ response="Clean" /\ result="Unknown")
NeverUncertain == ~(response="Timeout" /\ effect /\ result="Unknown")
=============================================================================
