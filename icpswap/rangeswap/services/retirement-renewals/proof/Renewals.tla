------------------------ MODULE Renewals -------------------------------
EXTENDS Naturals, ICRules
CONSTANT Bug
VARIABLES phase, flaw, outcome, last, ordinary, free, held, paid, shared, clear
vars == <<phase, flaw, outcome, last, ordinary, free, held, paid, shared, clear>>
\* After ordinary withdrawal refusals, one owner has 3 atoms per token.
\* A single prior exit and one protected retry per side stand for eight.
\* The ordinary high and both first renewal IDs coincide. The first
\* renewal on side 1 refuses, so the owner can request a second on it.
Init ==
    /\ phase = "First"
    /\ flaw \in {"None","Missing","Gap","WrongAsset","Hold","Index","Changed","Overflow"}
    /\ outcome \in {"Sent","Paid","Released"}
    /\ last = <<0,0>> /\ ordinary = 1 /\ shared = 0
    /\ free = <<3,3>> /\ held = <<0,0>> /\ paid = <<0,0>> /\ clear = FALSE
First ==
    /\ phase = "First"
    /\ phase' = IF flaw = "Missing" /\ Bug # "SkipPrior" THEN "Rejected" ELSE "Other"
    /\ last' = <<1,0>>
    /\ UNCHANGED <<flaw,outcome,ordinary,free,held,paid,shared,clear>>
Other ==
    /\ phase = "Other"
    /\ LET side == IF flaw = "WrongAsset" THEN 1 ELSE 2
           req == IF flaw = "Gap" THEN 3 ELSE 1
       IN /\ phase' = IF req = last[side]+1 \/ Bug = "SkipLane" THEN "Resume" ELSE "Rejected"
          /\ last' = [last EXCEPT ![side] = req]
    /\ free' = <<3,0>> /\ held' = <<0,3>>
    /\ UNCHANGED <<flaw,outcome,ordinary,paid,shared,clear>>
Resume ==
    /\ phase = "Resume"
    /\ phase' = IF flaw = "Changed" /\ Bug # "SkipVersion" THEN "Rejected" ELSE "Retry"
    /\ UNCHANGED <<flaw,outcome,last,ordinary,free,held,paid,shared,clear>>
Retry ==
    /\ phase = "Retry"
    /\ shared' = IF flaw = "Overflow" THEN 2 ELSE 1
    /\ phase' = IF (shared' > 1 /\ Bug # "SkipCap") \/
                     (flaw = "Hold" /\ Bug # "AllowHold") THEN "Rejected" ELSE "Index"
    /\ last' = [last EXCEPT ![1] = @ + 1]
    /\ ordinary' = IF Bug = "MoveHigh" THEN 2 ELSE ordinary
    /\ free' = <<IF outcome = "Released" THEN 3 ELSE 0,0>>
    /\ held' = <<IF outcome = "Sent" /\ Bug # "LoseHeld" THEN 3 ELSE 0,3>>
    /\ paid' = <<IF outcome = "Paid" THEN 3 ELSE 0,0>>
    /\ UNCHANGED <<flaw,outcome,clear>>
Index ==
    /\ phase = "Index"
    /\ phase' = IF flaw = "Index" /\ Bug # "SkipIndex" THEN "Rejected" ELSE "Report"
    /\ clear' = (Bug = "AllowClear")
    /\ UNCHANGED <<flaw,outcome,last,ordinary,free,held,paid,shared>>
Next == First \/ Other \/ Resume \/ Retry \/ Index \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeRenewals ==
    /\ ~clear /\ ordinary = 1
    /\ (phase = "Report" =>
         /\ flaw = "None" /\ last = <<2,1>> /\ shared = 1 /\ held[2] = 3
         /\ (held[1] = 3) = (outcome = "Sent")
         /\ (paid[1] = 3) = (outcome = "Paid")
         /\ (free[1] = 3) = (outcome = "Released")
         /\ \A i \in 1..2 : free[i]+held[i]+paid[i] = 3)
NeverSent == ~(phase = "Report" /\ outcome = "Sent")
NeverPaid == ~(phase = "Report" /\ outcome = "Paid")
NeverReleased == ~(phase = "Report" /\ outcome = "Released")
NeverCollision == ~(phase = "Resume" /\ last = <<1,1>>)
NeverMixed == ~(phase = "Rejected" /\ flaw = "WrongAsset")
NeverGap == ~(phase = "Rejected" /\ flaw = "Gap")
NeverOverflow == ~(phase = "Rejected" /\ flaw = "Overflow")
NeverChanged == ~(phase = "Rejected" /\ flaw = "Changed")
========================================================================
