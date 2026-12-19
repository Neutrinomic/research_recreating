--------------------------- MODULE Protection ---------------------------
EXTENDS Naturals
CONSTANT Bug
VARIABLES mode, changes, fee, rev, ticket, active, owed, bad
vars == <<mode,changes,fee,rev,ticket,active,owed,bad>>
Init ==
  /\ mode = 0 /\ changes = 0 /\ fee = 1 /\ rev = 0 /\ ticket = 0
  /\ active = FALSE /\ owed = 0 /\ bad = FALSE
Mode(m) ==
  /\ m # mode /\ changes < 4
  /\ (changes < 2 \/ m # 0 \/ Bug="Reopen")
  /\ (changes < 3 \/ m=1 \/ Bug="Stuck")
  /\ mode'=m /\ changes'=changes+1
  /\ UNCHANGED <<active,fee,rev,ticket,owed,bad>>
Begin ==
  /\ ~active /\ mode # 2 /\ rev < 3
  /\ active'=TRUE /\ ticket'=changes+rev
  /\ UNCHANGED <<mode,fee,changes,rev,owed,bad>>
Commit ==
  /\ active /\ active'=FALSE
  /\ LET fresh == ticket=changes+rev /\ mode # 2
         write == fresh \/ Bug="Race"
     IN /\ rev'= IF write THEN rev+1 ELSE rev
        /\ fee'= IF write THEN 3-fee ELSE fee
        /\ bad'=(bad \/ (write /\ ~fresh))
  /\ owed'=IF Bug="Rewrite" /\ owed # 0 THEN fee' ELSE owed
  /\ UNCHANGED <<mode,changes,ticket>>
Reserve ==
  /\ mode # 2 /\ owed=0 /\ fee=1 /\ owed'=fee
  /\ UNCHANGED <<mode,changes,fee,rev,active,ticket,bad>>
Seed == Bug="Seed" /\ bad'=TRUE /\ UNCHANGED <<mode,changes,fee,rev,ticket,active,owed>>
Next == Seed \/ (changes>=3 /\ mode=1 /\ rev=3 /\ UNCHANGED vars) \/ Begin \/ Commit \/ Reserve \/ (\E m \in 0..2: Mode(m))
Spec == Init /\ [][Next]_vars
Guarded ==
  /\ ~bad /\ owed \in {0,1}
  /\ (changes >= 3 => mode # 0)
  /\ (changes = 4 => mode = 1)
  /\ changes+rev <= 7
NeverRefresh == ~(owed=1 /\ rev=3 /\ fee=2)
NeverRecover == ~(changes=4 /\ mode=1 /\ rev=3)
NeverRace == ~(active /\ changes+rev # ticket /\ mode=2)
=============================================================================
