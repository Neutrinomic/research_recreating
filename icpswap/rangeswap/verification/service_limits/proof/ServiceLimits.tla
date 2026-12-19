--------------------------- MODULE ServiceLimits ---------------------------
EXTENDS Naturals
CONSTANT Bug
VARIABLES limit, cap, revision, seen, left, right, obligation, valid, fee, credit, history
v == <<limit,cap,revision,seen,left,right,obligation,valid,fee,credit,history>>
Init ==
  /\ limit \in BOOLEAN /\ cap \in BOOLEAN /\ revision=1 /\ seen=0
  /\ left \in BOOLEAN /\ right \in BOOLEAN
  /\ obligation=1 /\ valid=TRUE /\ fee= <<1,1>> /\ credit=0 /\ history=0
Probe ==
  /\ seen=0 /\ seen'=revision
  /\ UNCHANGED <<limit,cap,revision,left,right,obligation,valid,fee,credit,history>>
Drift ==
  /\ revision=1 /\ revision'=2
  /\ UNCHANGED <<limit,cap,seen,left,right,obligation,valid,fee,credit,history>>
Refresh ==
  /\ seen \in 1..2 /\ seen'=3
  /\ LET fresh == seen=revision \/ Bug="Stale"
         missing == IF Bug="Fallback" THEN 0 ELSE 1
     IN /\ fee' = IF fresh THEN <<IF left THEN 2 ELSE missing,IF right THEN 3 ELSE missing>> ELSE fee
        /\ valid'= (seen=revision \/ fee'=fee)
        /\ obligation'=IF Bug="Reprice" THEN fee'[1] ELSE obligation
  /\ UNCHANGED <<limit,cap,revision,left,right,credit,history>>
Collect ==
  /\ history=0 /\ (~cap \/ Bug="NoExit")
  /\ credit'=1 /\ history'=1
  /\ UNCHANGED <<limit,cap,revision,seen,left,right,obligation,valid,fee>>
Next == Probe \/ Drift \/ Refresh \/ Collect \/ UNCHANGED v
Spec == Init /\ [][Next]_v
Bounded ==
  /\ obligation=1 /\ valid /\ credit=history
  /\ (~left => fee[1]=1) /\ (~right => fee[2]=1)
  /\ (cap => credit=0)
NeverLeft == ~(fee= <<2,1>> /\ ~right)
NeverRight == ~(fee= <<1,3>> /\ ~left)
NeverFull == ~(limit /\ credit=1)
=============================================================================
