--------------------------- MODULE SingleExit --------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES phase, action, change, ready, reads, refreshes, withdrawals
vars == <<phase,action,change,ready,reads,refreshes,withdrawals>>
Init ==
  /\ phase = "Review" /\ action = "None" /\ change = "None"
  /\ ready \in BOOLEAN /\ reads = 0 /\ refreshes = 0 /\ withdrawals = 0
Review ==
  /\ phase = "Review" /\ phase' = "Confirm"
  /\ action' = IF ready THEN "Withdraw" ELSE "Refresh"
  /\ reads' = IF Fault = "Pair" THEN 1 ELSE 0
  /\ UNCHANGED <<change,ready,refreshes,withdrawals>>
Recheck ==
  /\ phase = "Confirm" /\ phase' = "Check"
  /\ change' \in {"None","Fee","Owner","Policy","Number","PeerCache","Clock","Identity"}
  /\ UNCHANGED <<action,reads,ready,refreshes,withdrawals>>
Send ==
  /\ phase = "Check"
  /\ LET ok == change = "None" \/ (change = "Owner" /\ Fault = "Switch")
               \/ (change = "PeerCache" /\ Fault = "SignedFees")
     IN /\ phase' = IF ok THEN "Pending" ELSE "Stop"
        /\ refreshes' = IF ok /\ action = "Refresh" THEN 1 ELSE 0
        /\ withdrawals' = IF ok /\ (action = "Withdraw" \/ Fault = "Combined") THEN 1 ELSE 0
  /\ UNCHANGED <<action,reads,ready,change>>
Observe ==
  /\ phase = "Pending" /\ phase' \in {"Lost", "Result"}
  /\ UNCHANGED <<action,reads,ready,change,refreshes,withdrawals>>
Repeat ==
  /\ phase = "Lost" /\ action = "Withdraw" /\ Fault = "Replay"
  /\ withdrawals = 1 /\ withdrawals' = 2
  /\ UNCHANGED <<phase,action,reads,ready,change,refreshes>>
Next == Review \/ Recheck \/ Send \/ Observe \/ Repeat \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Separate ==
  /\ reads = 0
  /\ withdrawals + refreshes <= 1
  /\ (withdrawals + refreshes > 0 => change = "None")
  /\ (withdrawals > 0 => ready /\ action = "Withdraw")
  /\ (refreshes > 0 => ~ready /\ action = "Refresh")
NeverPay == ~(withdrawals = 1 /\ phase = "Result")
NeverRefresh == ~(refreshes = 1 /\ phase = "Result")
NeverLost == ~(withdrawals = 1 /\ phase = "Lost")
NeverDrift == ~(phase = "Stop" /\ change = "PeerCache")
NeverSwitch == ~(phase = "Stop" /\ change = "Owner")
NeverClock == ~(phase = "Stop" /\ change = "Clock")
========================================================================
