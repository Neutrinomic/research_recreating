------------------------ MODULE EarningExit --------------------------
EXTENDS Integers
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES a, tick, published, moved, late, first
vars == <<a, tick, published, moved, late, first>>

\* One eligible, dissolving neuron has 20 stake and 2 staked maturity.
\* A prior vote worth three earns before or after unlock and full exit.
\* A roll started at time zero builds a page before or after each change.
Init ==
    /\ a = [stake |-> 20, free |-> 0, staked |-> 2, reward |-> 0,
            paid |-> 0, held |-> 0, ready |-> FALSE, old |-> 0, minted |-> 0]
    /\ tick=0 /\ published=0 /\ moved=0 /\ late=FALSE /\ first="None"

\* An elapsed lock can change apparent power without a write. Read all
\* lock terms at the creation time for the still-building page.
Save(x) == IF published=0 /\ a.old=0 /\ Fault#"Live"
           THEN [x EXCEPT !.old=a.stake+a.staked] ELSE x
Publish ==
    /\ published=0
    /\ published'=IF a.old>0 THEN a.old ELSE a.stake+a.staked
    /\ UNCHANGED <<a,tick,moved,late,first>>
Credit ==
    /\ a.reward=0
    /\ LET auto == tick=0 \/ Fault="ForceStake"
           award == [a EXCEPT !.reward=3, !.staked=@+(IF auto THEN 3 ELSE 0),
                             !.free=@+(IF auto THEN 0 ELSE 3)]
       IN /\ a'=IF Fault="DropLate" /\ a.stake=0 THEN [a EXCEPT !.reward=3]
                ELSE Save(award)
          /\ late'=(a.stake=0)
          /\ first'=IF tick=0 THEN "Credit" ELSE first
    /\ UNCHANGED <<tick,published,moved>>
Unlock ==
    /\ tick=0 /\ tick'=1
    /\ first'=IF first="None" THEN "Unlock" ELSE first
    /\ UNCHANGED <<a,published,moved,late>>
Settle(x) ==
    IF tick=1 /\ ~a.ready
    THEN [x EXCEPT !.staked=0, !.ready=TRUE,
              !.free=@ + (IF Fault="Forget" THEN 0 ELSE a.staked)]
    ELSE x
Take ==
    /\ tick=1 /\ a.stake>0
    /\ \E q \in {a.stake,5} :
         /\ (q=a.stake \/ moved=0)
         /\ LET base == Settle(a)
                next == [base EXCEPT !.stake=@-q,!.paid=@+q,
                          !.free=IF Fault="Erase" /\ q=a.stake THEN 0 ELSE @]
            IN \E ok \in BOOLEAN :
                 /\ a'=IC!Commit(a,Save(next),ok,TRUE)
                 /\ moved'=IF ok THEN moved+1 ELSE moved
    /\ UNCHANGED <<tick,published,late,first>>
Queue ==
    /\ tick=1 /\ a.held=0 /\ a.minted=0 /\ a.reward=3
    /\ LET x==Settle(a)
       IN a'=Save([x EXCEPT !.held=x.free,!.free=0])
    /\ UNCHANGED <<tick,moved,published,late,first>>
\* This step abstracts the already checked wait and mint receipt.
Pay ==
    /\ a.held>0 /\ a'=[a EXCEPT !.minted=a.held,!.held=0]
    /\ UNCHANGED <<tick,moved,published,late,first>>
Next == Publish \/ Credit \/ Unlock \/ Take \/ Queue \/ Pay \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
EarnExitSafe ==
    /\ a.stake + a.paid = 20
    /\ a.free + a.staked + a.held + a.minted = 2+a.reward
    /\ (a.ready => a.staked=0)
    /\ published \in {0,22}
    /\ (a.minted>0 => a.minted=5)
Complete == published=22 /\ a.paid=20 /\ a.minted=5 /\ moved=2
NeverEarlyCredit == ~(Complete /\ first="Credit")
NeverLateCredit == ~(Complete /\ late)
NeverDuringExit == ~(Complete /\ ~late /\ first="Unlock")
NeverAfterMint == ~(a.stake=20 /\ a.minted=5 /\ published=22)
======================================================================
