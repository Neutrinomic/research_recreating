------------------------------ MODULE RefundRoom ----------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES phase, buyers, due, covered, swap, funds, normal, event
vars == <<phase,buyers,due,covered,swap,funds,normal,event>>
\* One slot pair per attempt. A committed sale may still spend two
\* settlement pairs per buyer and one pair for residue before activation.
Base == IF phase="Commit" THEN 2*buyers+1 ELSE 0
Init == /\ phase \in {"Commit","Abort"} /\ buyers \in 1..2 /\ due=buyers
        /\ covered \in 0..2 /\ normal=0 /\ event="Start"
        /\ swap \in (buyers+covered)..(buyers+covered+2)
        /\ funds \in (buyers+covered+Base)..(buyers+covered+Base+2)
Publish == /\ phase="Commit"
           /\ phase'="Live" /\ funds'=funds-Base /\ event'="Published"
           /\ UNCHANGED <<buyers,due,covered,swap,normal>>
Extra ==
  /\ normal<2
  /\ LET floor == CASE Fault="Missing" -> buyers
                    [] Fault="Taken" -> covered
                    [] OTHER -> buyers+covered
         ready == phase#"Commit" /\ swap>buyers+covered /\ funds>buyers+covered
         ok == (phase#"Commit" \/ Fault="Early") /\ swap>floor
                /\ (funds>floor \/ Fault="Funds") /\ Fault#"Old"
     IN /\ event'=IF ok#ready THEN "Bad" ELSE IF ok THEN "Refund" ELSE "Held"
        /\ swap'=IF ok THEN swap-1 ELSE swap
        /\ funds'=IF ok THEN funds-1 ELSE funds
        /\ normal'=IF ok THEN normal+1 ELSE normal
  /\ UNCHANGED <<phase,buyers,due,covered>>
Priority(t) ==
  /\ IF t THEN covered>0 ELSE due>0
  /\ swap>0 /\ funds>0
  /\ covered'=IF t THEN covered-1 ELSE covered
  /\ due'=IF t THEN due ELSE due-1
  /\ swap'=swap-1 /\ funds'=funds-1 /\ event'="First"
  /\ UNCHANGED <<phase,buyers,normal>>
Next == Publish \/ Extra \/ (\E b \in BOOLEAN: Priority(b)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
RefundRoomSafe == event#"Bad" /\ swap>=due+covered /\ funds>=due+covered+Base
NeverLive == ~(phase="Live" /\ event="Refund" /\ covered>0 /\ due>0)
NeverAbort == ~(phase="Abort" /\ event="Refund" /\ covered>0 /\ due>0)
NeverHeld == ~(event="Held" /\ phase="Commit")
NeverSwap == ~(event="Held" /\ phase="Abort" /\ swap<funds)
NeverFunds == ~(event="Held" /\ phase="Live" /\ funds<swap)
NeverBoth == ~(normal=2 /\ due=0 /\ covered=0 /\ swap=0 /\ funds=0)
=============================================================================
