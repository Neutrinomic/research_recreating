--------------------------- MODULE Egress ---------------------------
EXTENDS Naturals
CONSTANT Bug
VARIABLES retired, pause, mode, state, refusals, sends, ended, value, extra, spent
v == <<retired,pause,mode,state,refusals,sends,ended,value,extra,spent>>
Init ==
  /\ retired = FALSE /\ pause = FALSE /\ mode = "Open" /\ state = "Reserved"
  /\ refusals = 0 /\ sends = 0 /\ ended = 0 /\ value = 0 /\ extra = 0 /\ spent = 0
Policy ==
  /\ \/ /\ ~retired /\ retired'=TRUE
        /\ mode' = IF pause /\ Bug # "Reopen" THEN "Pause" ELSE "Exit"
        /\ UNCHANGED pause
     \/ /\ pause' = ~pause
        /\ mode' = IF pause THEN IF retired THEN "Exit" ELSE "Open" ELSE "Pause"
        /\ UNCHANGED retired
  /\ UNCHANGED <<state,refusals,sends,ended,value,extra,spent>>
Send ==
  /\ mode # "Pause" /\ state \in {"Reserved","Hold"}
  /\ state' = "Sent" /\ sends' = sends + 1
  /\ UNCHANGED <<retired,pause,mode,refusals,ended,value,extra,spent>>
Reply(reply) ==
  /\ state = "Sent"
  /\ state' = CASE reply="Paid" -> "Paid"
                [] reply="Lost" -> IF Bug="Early" THEN "Available" ELSE "Unknown"
                [] reply="Rejected" -> "Available"
                [] OTHER -> IF refusals=1 /\ Bug # "Stall" THEN "Available" ELSE "Hold"
  /\ ended' = IF reply="Lost" THEN ended ELSE ended+1
  /\ refusals' = IF reply="Fee" THEN refusals+1 ELSE refusals
  /\ value' = IF state' \in {"Paid","Available"} THEN 1 ELSE 0
  /\ UNCHANGED <<retired,pause,mode,sends,extra,spent>>
Reconcile ==
  /\ state="Unknown" /\ state'="Paid" /\ value'=1 /\ ended'=ended+1
  /\ UNCHANGED <<retired,pause,mode,refusals,sends,extra,spent>>
Admit ==
  /\ state="Available" /\ mode # "Pause" /\ extra<2
  /\ extra'=extra+1 /\ value'=0 /\ refusals'=0 /\ state'="Reserved"
  /\ UNCHANGED <<retired,pause,mode,sends,ended,spent>>
Worker ==
  /\ mode="Open" /\ spent < (IF Bug="Budget" THEN 3 ELSE 2)
  /\ spent'=spent+1
  /\ UNCHANGED <<retired,pause,mode,state,refusals,sends,ended,value,extra>>
Return ==
  /\ (state="Hold" \/ (Bug="Mistake" /\ state="Unknown"))
  /\ mode # "Pause" /\ state'="Available" /\ value'=1
  /\ UNCHANGED <<retired,pause,mode,sends,ended,refusals,extra,spent>>
Next == Return \/ Policy \/ Send \/ (\E r \in {"Paid","Lost","Rejected","Fee"} : Reply(r)) \/ Reconcile \/ Admit \/ Worker
Spec == Init /\ [][Next]_v
SafeEgress ==
  /\ pause = (mode="Pause") /\ (retired => mode # "Open")
  /\ sends=ended + (IF state \in {"Sent","Unknown"} THEN 1 ELSE 0)
  /\ (value=1) = (state \in {"Available","Paid"})
  /\ (refusals=2 => state="Available")
  /\ sends <= 2*(extra+1)
  /\ spent <= 2
NeverRecover == ~(retired /\ state="Paid" /\ extra=2 /\ sends=6)
NeverHeld == ~(pause /\ retired /\ state="Unknown")
NeverRefund == ~(state="Available" /\ refusals=2)
=============================================================================
