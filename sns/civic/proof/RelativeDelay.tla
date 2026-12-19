------------------------------- MODULE RelativeDelay ---------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES old, row, requested, at, event, reviewed, writes
vars == <<old,row,requested,at,event,reviewed,writes>>

\* At 10 a member reviews a fixed lock, running countdown, expired
\* countdown or exact boundary. Only an explicit relock may leave expiry.
Cap == 8
Delay(n,t) == IF n.unlock=0 THEN n.delay ELSE IF n.unlock>t THEN n.unlock-t ELSE 0
Sample(delay,unlock) ==
    [delay |-> delay, unlock |-> unlock, since |-> IF delay>0 THEN 3 ELSE 0,
     free |-> 1, staked |-> 2, stake |-> 10, vote |-> 24]
Init ==
    /\ old \in {Sample(4,0),Sample(8,0),Sample(0,14),Sample(0,11),Sample(0,10),Sample(0,9)}
    /\ row=old /\ at=10 /\ event="Start" /\ writes=0 /\ requested=0
    /\ reviewed=(Delay(old,10)=0)

Submit(add,t,mode) ==
    /\ event="Start"
    /\ LET current == Delay(row,t)
           why == CASE mode#"Owner" -> mode
                    [] add=0 -> "Zero"
                    [] reviewed#(current=0) -> "Elapsed"
                    [] OTHER -> "Good"
           total == IF Fault="Absolute" THEN add ELSE current+add
           bounded == IF total<=Cap \/ Fault="NoCap" THEN total ELSE Cap
           running == IF Fault="Restart" /\ current=0 THEN TRUE ELSE row.unlock>t /\ Fault#"Drop"
           age == IF running THEN 0 ELSE IF current=0 /\ Fault#"Backdate" THEN t ELSE row.since
           release == IF current=0 /\ Fault#"Lose" THEN row.staked ELSE 0
           next == [row EXCEPT !.delay=IF running THEN 0 ELSE bounded,
                    !.unlock=IF running THEN t+bounded ELSE 0, !.since=age,
                    !.free=@+release, !.staked=@-release,
                    !.vote=IF Fault="Rewrite" THEN @+1 ELSE @]
       IN IF why#"Good" /\ Fault#why
          THEN /\ event'=why /\ UNCHANGED <<row,at,requested,writes>>
          ELSE /\ \E fits \in BOOLEAN:
                /\ row'=IC!Commit(row,next,TRUE,fits \/ Fault="Trap")
                /\ event'=IF fits THEN IF why="Good" THEN "Accepted" ELSE "Invalid" ELSE "NoSpace"
                /\ requested'=add /\ at'=t /\ writes'=IF fits THEN 1 ELSE 0

Repeat ==
    /\ event="Accepted" /\ row#old
    /\ event'="Repeat" /\ writes'=IF Fault="Repeat" THEN writes+1 ELSE writes
    /\ UNCHANGED <<row,at,requested>>
Next ==
    /\ UNCHANGED <<old,reviewed>>
    /\ \/ \E t \in {10,11}, add \in {0,1,3,8,30}: Submit(add,t,"Owner")
       \/ \E mode \in {"Signer","Busy","Stale","WrongMode"}: Submit(2,10,mode)
       \/ Repeat \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
RelativeSafe ==
    /\ row.vote=old.vote /\ row.stake=old.stake /\ row.staked+row.free=3
    /\ event#"Invalid" /\ writes<=1
    /\ IF writes=0 THEN row=old
       ELSE LET remaining == Delay(old,at)
                desired == remaining+requested
            IN /\ requested>0 /\ reviewed=(remaining=0)
               /\ Delay(row,at)=(IF desired>Cap THEN Cap ELSE desired)
               /\ IF old.unlock>at THEN row.delay=0 /\ row.unlock>at /\ row.since=0
                  ELSE row.unlock=0 /\ row.since=(IF remaining=0 THEN at ELSE old.since)
               /\ row.free=(IF remaining=0 THEN 3 ELSE 1)
NeverExtend == ~(event="Accepted" /\ old.delay=4 /\ row.delay=7)
NeverRunning == ~(event="Accepted" /\ old.unlock=14 /\ row.unlock=17 /\ at=11)
NeverRelock == ~(event="Accepted" /\ old.unlock=9 /\ row.delay=3 /\ row.since=11)
NeverBoundary == ~(event="Accepted" /\ old.unlock=10 /\ at=10 /\ row.delay=1)
NeverClamped == ~(event="Accepted" /\ old.delay=4 /\ row.delay=8 /\ requested=30)
NeverSaturated == ~(event="Accepted" /\ old.delay=Cap /\ row=old)
NeverRefused == event#"Elapsed"
NeverStale == event#"Stale"
NeverRepeat == event#"Repeat"
NeverZero == event#"Zero"
NeverTrap == event#"NoSpace"
NeverSigner == event#"Signer"
NeverBusy == event#"Busy"
=============================================================================
