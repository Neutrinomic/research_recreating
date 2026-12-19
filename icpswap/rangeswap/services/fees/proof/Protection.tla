------------------------------ MODULE Protection ------------------------------
EXTENDS Naturals
CONSTANT Bug
VARIABLES token, age, quote, actual, status
vars == <<token,age,quote,actual,status>>
Init ==
    /\ token \in {"ICP","ICS","Other"}
    /\ age \in {0,1799,1800,86400,86401}
    /\ quote \in {89,90,100}
    /\ actual \in {1,94,96}
    /\ status = "Ready"
Base == (quote * 9500) \div 10000
Minimum == (Base * actual) \div 96
Eligible == token = "Other" /\ age >= 1800 /\ age <= 86400
Pass == Eligible /\ quote * 10000 >= 100 * 9000 /\ Minimum > 0
Check ==
    /\ status = "Ready"
    /\ status' = IF Eligible /\ quote >= 90 /\ (Bug \/ Minimum > 0)
                   THEN "Converted" ELSE "Skipped"
    /\ UNCHANGED <<token,age,quote,actual>>
Next == Check \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafePrice == status = "Ready" \/ ((status = "Converted") = Pass)
NeverBoundary == ~(status = "Converted" /\ age = 86400 /\ quote = 90 /\ Minimum = 85)
NeverSmall == ~(status = "Skipped" /\ Eligible /\ quote = 90 /\ Minimum = 0)
NeverDeviation == ~(status = "Skipped" /\ Eligible /\ quote = 89 /\ Minimum > 0)
NeverExcluded == ~(status = "Skipped" /\ token = "ICS" /\ quote = 100 /\ age = 1800 /\ actual = 96)
NeverStale == ~(status = "Skipped" /\ token = "Other" /\ age = 86401 /\ quote = 100 /\ actual = 96)
=============================================================================
