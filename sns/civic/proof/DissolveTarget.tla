----------------------------- MODULE DissolveTarget -----------------------------
EXTENDS Integers
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES original, n, event, chosen
vars == <<original,n,event,chosen>>

\* One target-setting operation. 8 normalized units is the maximum.
\* Use ordered sentinel tags for u32::MAX and u32::MAX+1 in the delta,
\* not the absolute target. TLC uses small machine integers.
Now == 10
Cap == 8
Delay(s) == IF s.unlock=0 THEN s.delay ELSE IF s.unlock>Now THEN s.unlock-Now ELSE 0
AtMax == Now+Delay(original)+30
TooWide == AtMax+1
Sample(delay,unlock,age) ==
    [delay |-> delay,unlock |-> unlock,since |-> age,
     power |-> IF delay>0 THEN 20+delay ELSE 20,
     free |-> 3,staked |-> 2]
Init ==
    /\ original \in {Sample(4,0,2),Sample(8,0,2),Sample(0,14,0),
                     Sample(0,10,0),Sample(0,9,0),Sample(0,0,0)}
    /\ n=original /\ event="Start" /\ chosen=0
Running == original.unlock>Now
Mature == Delay(original)=0
Apply(target,mode) ==
    /\ event="Start"
    /\ LET desired == target-Now
           curr == Delay(original)
           why == CASE mode#"Owner" -> mode
                    [] target<Now -> "Past"
                    [] desired<curr -> "Sooner"
                    [] desired=curr -> "Equal"
                    [] target>AtMax -> "Wide"
                    [] OTHER -> "Good"
           bounded == IF desired<=Cap \/ Fault="NoCap" THEN desired ELSE Cap
           running == IF Fault="Restart" /\ Mature THEN TRUE
                      ELSE IF Fault="DropClock" THEN FALSE ELSE Running
           since == IF Running THEN 0
                    ELSE IF Mature /\ Fault#"Backdate" THEN Now ELSE original.since
           release == IF Mature /\ Fault#"LoseMaturity" THEN original.staked ELSE 0
           next == [n EXCEPT !.delay=IF running THEN 0 ELSE bounded,
                     !.unlock=IF running THEN Now+bounded ELSE 0,
                     !.since=since,!.free=@+release,!.staked=@-release,
                     !.power=IF Fault="Rewrite" THEN @+bounded ELSE @]
       IN IF why#"Good" /\ Fault#why
          THEN /\ event'=why /\ UNCHANGED <<n,chosen>>
          ELSE /\ \E fits \in BOOLEAN:
                    /\ n'=IC!Commit(n,next,TRUE,fits)
                    /\ event'=IF fits THEN IF why="Good" THEN "Accepted" ELSE "Invalid" ELSE "Trap"
                    /\ chosen'=IF fits THEN target ELSE 0
Step == \/ \E target \in {9,10,11,13,14,16,19,AtMax,TooWide}: Apply(target,"Owner")
        \/ \E m \in {"Signer","Vesting","Busy"}: Apply(17,m)
        \/ UNCHANGED vars
Next == /\ Step /\ UNCHANGED original
Spec == Init /\ [][Next]_vars

DissolveSafe ==
    /\ n.power=original.power /\ n.free+n.staked=5 /\ event#"Invalid"
    /\ IF event="Accepted"
       THEN /\ chosen>Now+Delay(original) /\ chosen<=AtMax
            /\ Delay(n)=(IF chosen>Now+Cap THEN Cap ELSE chosen-Now)
            /\ Delay(n)>=Delay(original)
            /\ IF Running THEN n.delay=0 /\ n.unlock>Now /\ n.since=0
               ELSE n.unlock=0 /\ n.since=(IF Mature THEN Now ELSE original.since)
            /\ n.free=(IF Mature THEN 5 ELSE 3)
       ELSE n=original /\ chosen=0

NeverRelative == ~(event="Accepted" /\ original.delay=4 /\ n.delay=6 /\ n.since=2)
NeverRunning == ~(event="Accepted" /\ Running /\ n.unlock=16)
NeverCapped == ~(event="Accepted" /\ Running /\ chosen=19 /\ n.unlock=18)
NeverAtMaximum == ~(event="Accepted" /\ original.delay=Cap /\ chosen=AtMax /\ n.delay=Cap)
NeverExpired == ~(event="Accepted" /\ original.unlock=9 /\ n.delay=1 /\ n.since=Now)
NeverBoundary == ~(event="Accepted" /\ original.unlock=Now /\ n.delay=6 /\ n.free=5)
NeverNoLock == ~(event="Accepted" /\ original.unlock=0 /\ original.delay=0 /\ n.delay=6)
NeverVesting == event#"Vesting"
NeverSigner == event#"Signer"
NeverBlocked == event#"Busy"
NeverPast == event#"Past"
NeverWide == event#"Wide"
NeverSooner == event#"Sooner"
NeverEqual == ~(event="Equal" /\ Running)
NeverTrap == event#"Trap"
==============================================================================
