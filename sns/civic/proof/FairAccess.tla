------------------------------ MODULE FairAccess ------------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES path, step, x, y, z
vars == <<path,step,x,y,z>>
Init ==
    /\ path \in {"Recent","Eligibility","Propose","Children","Stake","Follow","Budget","Quiet"}
    /\ step = 0 /\ x = 0 /\ y = 0 /\ z = 0

\* x = one principal's open polls, y = independent polls.
Open ==
    /\ path = "Propose" /\ step < 18
    /\ \/ /\ step < 3 /\ x' = IF x < 2 \/ Fault = "Flood" THEN x+1 ELSE x
          /\ y' = y
       \/ /\ step >= 3 /\ x' = x /\ y' = IF x+y < 16 THEN y+1 ELSE y
    /\ step' = step+1 /\ UNCHANGED z

\* Last 17 seats. A failed transfer can be retried on its reserved seat.
Split ==
    /\ path = "Children" /\ step < 19
    /\ x' = IF step < 17 /\ (x < 16 \/ Fault = "Consume") THEN x+1 ELSE x
    /\ y' = IF step = 17 /\ x < 17 THEN 1 ELSE y
    /\ z' = IF step = 18 THEN 1 ELSE z
    /\ step' = step+1

\* x = gross, y = held or owed, z = power before bonuses on the older poll.
Credit ==
    /\ path = "Stake" /\ step < 4 /\ step' = step+1
    /\ x' = CASE step = 0 -> 10 [] step = 3 /\ Fault # "Bar" -> x+1 [] OTHER -> x
    /\ y' = CASE step = 1 -> 1 [] step = 3 /\ Fault = "Forgive" -> 0 [] OTHER -> y
    /\ z' = IF step = 2 THEN IF Fault = "Cliff" THEN 0 ELSE x-y ELSE z

\* A full delegate keeps all prior edges. A newly funded child can vote directly.
Follow ==
    /\ path = "Follow" /\ step = 0 /\ step' = 1
    /\ x' \in {63,64} /\ y' = IF x' < 64 \/ Fault = "Overflow" THEN 1 ELSE 0
    /\ z' = IF x' = 64 /\ Fault = "Block" THEN 0 ELSE 1

\* A vote does not encumber funds. Only actual dispatch checks the limit.
File ==
    /\ path = "Budget" /\ step < 5 /\ step' = step+1
    /\ x' = (IF step < 3 /\ (Fault # "Censor" \/ x < 2) THEN x+1 ELSE x)
    /\ y' = (IF step >= 2 /\ (y < 2 \/ Fault = "Overbook") THEN y+1 ELSE y)
    /\ z' = (IF step = 4 THEN 1 ELSE z)

\* Three consecutive early decisions for a single owner, then another
\* principal files. No older record has left the recent sixteen yet.
Recent ==
    /\ path = "Recent" /\ step < 4 /\ step' = step+1
    /\ x' = (IF step < 3 /\ (x < 2 \/ Fault = "Early") THEN x+1 ELSE x)
    /\ y' = (IF step = 3 THEN 1 ELSE y)
    /\ UNCHANGED z

\* Only direct addition of a new edge. A member can always remove one.
Eligible ==
    /\ path = "Eligibility" /\ step = 0 /\ step' = 1
    /\ x' \in {0,1} /\ y' \in {0,1}
    /\ z' = (IF (x' = 1 \/ Fault = "Dust") /\ (y' = 1 \/ Fault = "Silent") THEN 1 ELSE 0)

Pass(a,b) == a >= 200 /\ b >= 2
\* All these tallies already lead with >67 percent of cast votes.
Vote ==
    /\ path = "Quiet" /\ step = 0 /\ step' = 1
    /\ x' \in {180,190,300} /\ y' \in {1,2}
    /\ z' = IF Fault # "Rush" /\ Pass(x',y') # Pass(x'+10,y'+1) THEN 1 ELSE 0

Next == /\ UNCHANGED path /\ (Recent \/ Eligible \/ Open \/ Split \/ Credit \/ Follow \/ File \/ Vote \/ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
FairSafe ==
    /\ (path = "Propose" => x <= 2 /\ x+y <= 16 /\ (step = 18 => y = 14))
    /\ (path = "Children" => x <= 16 /\ (step = 19 => y = 1 /\ z = 1))
    /\ (path = "Stake" /\ step >= 3 => z = 9 /\ y = 1 /\ (step = 4 => x-y = 10))
    /\ (path = "Follow" /\ step = 1 => x+y <= 64 /\ z = 1 /\ (x = 63 => y = 1))
    /\ (path = "Budget" => y <= 2 /\ (step = 5 => x = 3 /\ y = 2 /\ z = 1))
    /\ (path = "Recent" => x <= 2 /\ (step = 4 => y = 1))
    /\ (path = "Eligibility" /\ step = 1 => z = x*y)
    /\ (path = "Quiet" /\ step = 1 => (z = 1) = ((x = 190) \/ (x = 300 /\ y = 1)))
NeverOther == ~(path = "Propose" /\ y = 14)
NeverClaim == ~(path = "Children" /\ y = 1 /\ z = 1)
NeverRecover == ~(path = "Stake" /\ step = 4 /\ x = 11)
NeverDirect == ~(path = "Follow" /\ x = 64 /\ y = 0 /\ z = 1)
NeverInherit == ~(path = "Follow" /\ x = 63 /\ y = 1)
NeverTwoAssets == ~(path = "Budget" /\ z = 1 /\ x = 3 /\ y = 2)
NeverEarly == ~(path = "Recent" /\ x = 2 /\ y = 1)
NeverEligible == ~(path = "Eligibility" /\ z = 1)
NeverDust == ~(path = "Eligibility" /\ step = 1 /\ x = 0 /\ y = 1 /\ z = 0)
NeverFloor == ~(path = "Quiet" /\ x = 190 /\ y = 2 /\ z = 1)
NeverQuorum == ~(path = "Quiet" /\ x = 300 /\ y = 1 /\ z = 1)
NeverSteady == ~(path = "Quiet" /\ x = 300 /\ y = 2 /\ z = 0)
=============================================================================
