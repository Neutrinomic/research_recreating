--------------------------- MODULE Monitor ---------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Bug
VARIABLES states, index, totals, attempts, mode
v == <<states, index, totals, attempts, mode>>
Legs == 1..3
Assets == 1..2
Asset(i) == IF i=2 THEN 2 ELSE 1
Gross(i) == i+1
Pending == {"reserved","sent","unknown","held","disputed"}
Init ==
 /\ states = [i \in Legs |-> "new"]
 /\ index = {} /\ totals = [a \in Assets |-> 0]
 /\ attempts = [i \in Legs |-> 0]
 /\ mode = "open"
Enabled(i) ==
 CASE states[i]="new" -> {"reserved"}
   [] states[i]="reserved" /\ (mode="open" \/ Bug="Pause") -> {"sent"}
   [] states[i]="sent" -> {"unknown","held","paid","disputed","returned"}
   [] states[i]="held" -> {"returned"}
   [] states[i]="unknown" -> IF Bug="Replay" THEN {"paid","reserved"} ELSE {"paid"}
   [] OTHER -> {}
Step(i) ==
 \E next \in Enabled(i):
    /\ states' = [states EXCEPT ![i]=next]
    /\ attempts' = [attempts EXCEPT ![i]=IF next="sent" THEN @+1 ELSE @]
    /\ index' = IF next \in Pending /\ ~(next="unknown" /\ Bug="Drop") THEN index \cup {i} ELSE index \ {i}
    /\ totals' = [totals EXCEPT ![Asset(i)]=IF next="reserved" THEN @+Gross(i) ELSE IF next \in Pending THEN @ ELSE @-Gross(i)]
    /\ mode' = IF next="sent" /\ mode="paused" THEN "breach" ELSE mode
Next == (\E i \in Legs : Step(i)) \/ (mode' \in {"open","paused"} /\ UNCHANGED <<states,index,totals,attempts>>)
Spec == Init /\ [][Next]_v
Value(i) == IF states[i] \in Pending THEN Gross(i) ELSE 0
SafeMonitor ==
 /\ mode # "breach"
 /\ \A i \in Legs: attempts[i]<=1
 /\ index={i \in Legs: states[i] \in Pending}
 /\ totals[1]=Value(1)+Value(3)
 /\ totals[2]=Value(2)
NeverMixed == ~(states[1]="unknown" /\ states[2]="paid" /\ states[3]="held")
NeverZero == ~(index={} /\ states[1]="returned" /\ states[2]="paid" /\ states[3]="paid")
NeverPaused == ~(mode="paused" /\ states[1]="sent" /\ states[2]="disputed" /\ states[3]="reserved")
=============================================================================
