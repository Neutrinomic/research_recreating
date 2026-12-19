----------------------------- MODULE IndexBind -----------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES old, seed, pin, state, bad
vars == <<old,seed,pin,state,bad>>
Init == /\ old \in BOOLEAN /\ seed \in {"None","Index","Collision"}
        /\ pin="None" /\ state="Install" /\ bad=FALSE
Install ==
  /\ state="Install"
  /\ LET fresh == seed="Index" \/ (Fault="Collision" /\ seed="Collision")
                   \/ (Fault="Missing" /\ seed="None")
         stored == IF old /\ Fault#"Retro" THEN "None" ELSE seed
     IN /\ state'=IF old \/ fresh THEN "Pending" ELSE "Rejected"
        /\ pin'=stored
        /\ bad'=((fresh#(seed="Index") /\ ~old) \/ (old /\ stored#"None"))
  /\ UNCHANGED <<old,seed>>
Keep ==
  /\ state="Pending"
  /\ state'="Kept" /\ pin'=IF Fault="Replace" THEN "Other" ELSE pin
  /\ bad'=((pin'#pin))
  /\ UNCHANGED <<old,seed>>
Open(g,r,f,b,t) ==
  /\ state \in {"Pending","Kept"}
  /\ LET ok == g=pin /\ r=pin /\ t /\ (old \/ (f="Index" /\ b="Token"))
         both == (f="Index" \/ Fault="Forward" \/ (Fault="Outage" /\ f="Down"))
                 /\ (b="Token" \/ Fault="Backward")
         allow == (g=pin \/ Fault="Peer") /\ (r=pin \/ Fault="Root") /\
                  (t \/ Fault="Deadline") /\ (pin="None" \/ both)
     IN /\ bad'=((ok#allow))
        /\ state'=CASE allow /\ old -> "Legacy"
                      [] allow /\ state="Kept" -> "Resumed"
                      [] allow -> "Open"
                      [] ~t -> "Expired"
                      [] g#pin \/ r#pin -> "Mismatch"
                      [] f="Down" \/ b="Down" -> "Offline"
                      [] OTHER -> "Rebound"
  /\ UNCHANGED <<old,seed,pin>>
Next == Install \/ Keep \/ (\E g,r \in {"None","Index","Other"},
             f \in {"Index","Other","Down"}, b \in {"Token","Other","Down"}, t \in BOOLEAN:
             Open(g,r,f,b,t)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
IndexBindSafe == ~bad
NeverReject == state#"Rejected"
NeverKeep == state#"Resumed"
NeverLegacy == state#"Legacy"
NeverOpen == state#"Open"
NeverPeers == state#"Mismatch"
NeverChanged == state#"Rebound"
NeverOffline == state#"Offline"
NeverExpire == state#"Expired"
=============================================================================
