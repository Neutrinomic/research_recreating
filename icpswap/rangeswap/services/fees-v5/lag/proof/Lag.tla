------------------------------ MODULE Lag ------------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES age, gap, stage, wallet, dust, credit, fees, ordered
vars == <<age,gap,stage,wallet,dust,credit,fees,ordered>>

\* One successful wallet payment and deposit, or neither when already stale.
\* Time is in milliseconds. One step models the three intervening deadlines.
Init ==
    /\ age \in {2000000,85920000,86220000,86270750,86400000,86401000}
    /\ gap \in {180000,180750}
    /\ stage = "Prepare" /\ wallet = 100 /\ dust = 0 /\ credit = 0 /\ fees = 0
    /\ ordered = FALSE

Deposit ==
    /\ stage = "Prepare" /\ (age <= 86400000 \/ Fault = "SkipFirst")
    /\ stage' = "Review" /\ wallet' = 0 /\ dust' = 2 /\ credit' = 94 /\ fees' = 4
    /\ UNCHANGED <<age,gap,ordered>>
Refuse ==
    /\ stage = "Prepare" /\ age > 86400000 /\ Fault # "SkipFirst"
    /\ stage' = "Refused"
    /\ UNCHANGED <<age,gap,wallet,dust,credit,fees,ordered>>
Review ==
    /\ stage = "Review"
    /\ ordered' = Dispatched(TRUE,0,TRUE,(age + gap <= 86400000 \/ Fault = "SkipSecond"))
    /\ stage' = "Checked"
    /\ UNCHANGED <<age,gap,wallet,dust,credit,fees>>
Next == Deposit \/ Refuse \/ Review \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

SafeLag ==
    /\ wallet + dust + credit + fees = 100
    /\ (age > 86400000 => wallet = 100 /\ ~ordered)
    /\ (stage = "Checked" => ordered = (age + gap <= 86400000))
    /\ (~ordered /\ stage = "Checked" => credit = 94 /\ dust = 2)
NeverEarly == ~(stage = "Refused" /\ wallet = 100)
NeverLate == ~(stage = "Checked" /\ age = 86270750 /\ ~ordered /\ gap = 180750)
NeverBoundary == ~(stage = "Checked" /\ age + gap = 86400000 /\ ordered)
NeverAdmitted == ~(stage = "Checked" /\ age = 2000000 /\ ordered)
=============================================================================
