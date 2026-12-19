--------------------------- MODULE AnchorClock ----------------------------
EXTENDS Naturals, Sequences
IC == INSTANCE ICRules
I == INSTANCE ICIngress
C == INSTANCE ICClock
CONSTANT Fault
VARIABLE s
vars == <<s>>
\* One market and epoch. Each valid authorized report has the next sequence.
\* A zero pricing minute means unavailable. Model whole seconds.
Row(t,p,ok,trap,stamp,minute) ==
    [t |-> t, p |-> p, ok |-> ok, trap |-> trap, want |-> <<stamp,minute>>]
Start == Row(120,180,TRUE,FALSE,120,180)
History(k) ==
    CASE k="repeat" -> <<Start,Row(151,180,TRUE,FALSE,120,180),Row(181,180,TRUE,FALSE,120,180)>>
      [] k="unknown" -> <<Start,Row(143,0,TRUE,FALSE,143,180),Row(176,180,TRUE,FALSE,143,180)>>
      [] k="rollback" -> <<Start,Row(200,240,TRUE,TRUE,120,180),Row(201,240,TRUE,FALSE,201,240)>>
      [] k="next" -> <<Start,Row(194,240,FALSE,FALSE,120,180),Row(250,240,TRUE,FALSE,240,240)>>
Init == \E k \in {"repeat","unknown","rollback","next"} :
    s = [course |-> k, pc |-> 0, clock |-> C!Start({"venue"},0), d |-> <<0,0>>, ok |-> TRUE]
Step ==
    /\ s.pc < Len(History(s.course))
    /\ LET e == History(s.course)[s.pc+1]
           clock == C!Advance(s.clock,"venue",e.t)
           t == C!Now(clock,"venue")
           m == I!Start(I!Receive(I!Entry(1000),t),t)
           stamp == IF e.p=0 \/ e.p>t \/ Fault="receipt" THEN t ELSE e.p
           allow == /\ stamp > s.d[1] /\ (e.ok \/ Fault="failed")
                    /\ (e.p=0 \/ e.p>s.d[2] \/ Fault="repeat")
           minute == IF e.p=0 /\ Fault#"clear" THEN s.d[2] ELSE e.p
           proposal == IF allow THEN <<stamp,minute>> ELSE s.d
           d == IC!Commit(s.d,proposal,~e.trap \/ Fault="trap",TRUE)
           r == I!Respond(m,t,IF e.trap THEN "rejected" ELSE "replied",0)
       IN s' = [s EXCEPT !.pc = @+1, !.clock = clock, !.d = d,
                         !.ok = d=e.want /\ (r.status="rejected" => d=s.d)]
Next == Step \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
AnchorClockSafety == s.ok
Done(k) == s.course=k /\ s.pc=Len(History(k))
NeverRepeat == ~Done("repeat")
NeverUnknown == ~Done("unknown")
NeverRollback == ~Done("rollback")
NeverNext == ~Done("next")
===========================================================================
