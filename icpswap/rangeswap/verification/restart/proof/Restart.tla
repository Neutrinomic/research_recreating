----------------------------- MODULE Restart ------------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES initialScan, initialDeadline, gate, leg, order, scan, deadline, passes, payment, wake, sent,
          reads, race, fee, phase
vars == <<initialScan, initialDeadline, gate, leg, order, scan, deadline, passes, payment, wake, sent,
          reads, race, fee, phase>>
Allowed == gate \in {"Open", "Exit"}
Eligible == Allowed /\ leg = "Ready"
Orders == gate = "Open" /\ order # "None"
Idle == order # "Ticket" /\ leg \notin {"Assigned","Unknown"}
Init ==
   /\ gate \in {"Open","Exit","Paused","Dispatch","Inactive","Stranger"}
   /\ leg \in {"None","Ready","Assigned","Unknown","FeeHold","Blocked"}
   /\ order \in {"None","Queued","Ticket"}
   /\ scan \in {0, 3} /\ deadline \in {0, 2}
   /\ initialScan = scan /\ initialDeadline = deadline
   /\ passes = 0 /\ payment = FALSE /\ wake = FALSE /\ sent = 0
   /\ reads = 0 /\ race = "None" /\ fee = FALSE /\ phase = "Call"
Notify ==
   /\ phase = "Call" /\ passes < 2 /\ passes' = passes + 1
   /\ payment' = (Eligible \/ (Fault = "Fence" /\ gate = "Dispatch" /\ leg = "Ready"))
   /\ wake' = Orders
   /\ scan' = IF payment' /\ (scan = 0 \/ Fault = "Rewind") THEN 1 ELSE scan
   /\ deadline' = IF wake' /\ (deadline = 0 \/ Fault = "Postpone") THEN 1 ELSE deadline
   /\ sent' = IF Fault = "Retry" /\ Allowed /\ leg = "Unknown" THEN 1 ELSE sent
   /\ phase' \in IF passes = 0 THEN {"Call","Done","Probe"} ELSE {"Done","Probe"}
   /\ UNCHANGED <<initialScan,initialDeadline,gate,leg,order,reads,race,fee>>
Drift ==
   /\ phase = "Probe" /\ reads > 0 /\ race = "None"
   /\ race' \in {"Revoked","Epoch","Paused","Busy","BadReply"}
   /\ UNCHANGED <<initialScan,initialDeadline,gate,leg,order,scan,deadline,passes,payment,wake,sent,reads,fee,phase>>
Check ==
   /\ phase = "Probe"
   /\ LET ok == Allowed /\ (Idle \/ Fault = "Reticket") /\
                 (race = "None" \/ (Fault = "Stale" /\ race = "Epoch"))
      IN /\ reads' = IF ok /\ reads < 2 THEN reads + 1 ELSE reads
         /\ fee' = (ok /\ reads = 2)
         /\ phase' = IF ~ok \/ reads = 2 THEN "Done" ELSE "Probe"
   /\ UNCHANGED <<initialScan,initialDeadline,gate,leg,order,scan,deadline,passes,payment,wake,sent,race>>
Next == Notify \/ Drift \/ Check \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Guarded ==
   /\ sent = 0 /\ reads <= 2 /\ (reads > 0 => Allowed /\ Idle)
   /\ (fee => reads = 2 /\ race = "None" /\ phase = "Done")
   /\ (passes > 0 => payment = Eligible /\ wake = Orders)
   /\ (initialScan = 3 => scan = 3) /\ (initialDeadline = 2 => deadline = 2)
NeverWake == ~(passes = 2 /\ payment /\ wake /\ scan = 1 /\ deadline = 1)
NeverKeep == ~(passes = 2 /\ payment /\ wake /\ scan = 3 /\ deadline = 2)
NeverFee == ~(fee /\ reads = 2)
NeverLate == ~(race = "Epoch" /\ reads = 2 /\ phase = "Done" /\ ~fee)
NeverBusy == ~(order = "Ticket" /\ wake /\ phase = "Done" /\ reads = 0)
NeverUnknown == ~(leg = "Unknown" /\ gate = "Open" /\ phase = "Done" /\ ~payment)
NeverExit == ~(gate = "Exit" /\ payment /\ ~wake /\ phase = "Done")
NeverUnauthorized == ~(gate = "Stranger" /\ order = "Queued" /\ leg = "Ready" /\ phase = "Done")
============================================================================
