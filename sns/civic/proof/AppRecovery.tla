----------------------------- MODULE AppRecovery -----------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES phase, paused, blocked, holder, changed, writes
vars == <<phase,paused,blocked,holder,changed,writes>>
\* An uncertain pause or a denied install cannot grant installation.
\* Reads and idempotent resume are ordered on the same Root-to-app link.
Init ==
   /\ phase \in {"Pause","Denied","Install"} /\ paused \in BOOLEAN
   /\ (phase = "Install" => paused)
   /\ holder = 1 /\ blocked = TRUE /\ changed = FALSE /\ writes = 0
Observe ==
   /\ phase = "Pause"
   /\ phase' = IF Fault = "AssumeDrained" /\ paused THEN "Permit" ELSE "Denied"
   /\ blocked' = FALSE /\ UNCHANGED <<paused,holder,changed,writes>>
Restore ==
   /\ phase = "Denied" /\ writes < 2
   /\ writes' = writes+1 /\ UNCHANGED <<holder,changed>>
   /\ \E delivered,reply \in BOOLEAN :
       /\ paused' = IF delivered THEN FALSE ELSE paused
       /\ blocked' = (~reply \/ ~delivered)
       /\ phase' = IF (delivered /\ reply) \/ Fault = "Guess" THEN "Release" ELSE "Denied"
Release ==
   /\ phase = "Release" /\ holder' = 2 /\ phase' = "Later"
   /\ UNCHANGED <<paused,changed,writes,blocked>>
Late ==
   /\ phase = "Later" /\ phase' = "OtherJob"
   /\ paused' = TRUE /\ changed' = (Fault = "Stale")
   /\ UNCHANGED <<holder,writes,blocked>>
Inspect ==
   /\ phase = "Install" /\ phase' = "Hold"
   /\ UNCHANGED <<holder,writes,changed,paused,blocked>>
Uncertain ==
   /\ phase = "Install" /\ Fault = "Unlock" /\ phase' = "Release"
   /\ UNCHANGED <<holder,writes,changed,paused,blocked>>
Next == Inspect \/ Observe \/ Restore \/ Release \/ Late \/ Uncertain \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
AppRecoverySafe ==
   /\ phase # "Permit" /\ ~changed
   /\ (phase \in {"Release","Later"} => ~paused /\ ~blocked)
   /\ (phase \in {"Pause","Denied","Install"} => holder = 1)
NeverNoPause == ~(phase = "Denied" /\ ~paused /\ ~blocked)
NeverPaused == ~(phase = "Denied" /\ paused /\ ~blocked)
NeverLost == ~(phase = "Denied" /\ ~paused /\ blocked /\ writes = 1)
NeverRetry == ~(phase = "Later" /\ writes = 2)
NeverNext == ~(phase = "OtherJob" /\ holder = 2)
NeverInstall == ~(phase = "Hold" /\ holder = 1 /\ blocked)
=============================================================================
