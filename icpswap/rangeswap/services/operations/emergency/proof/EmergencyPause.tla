------------------------ MODULE EmergencyPause ------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES pc, approval, changed, busy, sent, mode, reply, after, seen
vars == <<pc, approval, changed, busy, sent, mode, reply, after, seen>>
Drift == {"Target", "Caller", "Authority", "Digest", "Generation", "Epoch", "Locked", "Expired"}
Init ==
   /\ pc = "Review" /\ approval = FALSE /\ changed = "None" /\ busy = FALSE
   /\ sent = 0 /\ mode = 0 /\ reply = "None" /\ after = "None" /\ seen = FALSE
Review ==
   /\ pc = "Review" /\ approval' \in BOOLEAN /\ pc' = "Ready"
   /\ UNCHANGED <<changed, busy, sent, mode, reply, after, seen>>
Trade ==
   /\ pc = "Ready" /\ ~busy /\ busy' = TRUE
   /\ UNCHANGED <<pc, approval, changed, sent, mode, reply, after, seen>>
Race ==
   /\ pc = "Ready" /\ changed = "None" /\ changed' \in Drift
   /\ UNCHANGED <<pc, approval, busy, sent, mode, reply, after, seen>>
Eligible == (approval \/ Fault = "Approval")
         /\ (changed = "None" \/ (Fault = "Stale" /\ changed = "Generation"))
Reject ==
   /\ pc = "Ready" /\ ~Eligible /\ pc' = "Done"
   /\ UNCHANGED <<approval, changed, busy, sent, mode, reply, after, seen>>
Attempt ==
   /\ pc = "Ready" /\ Eligible /\ pc' = "Inspect" /\ sent' = sent + 1
   /\ reply' \in {"Accepted", "Lost", "Denied"}
   /\ mode' \in CASE reply' = "Accepted" -> {2} [] reply' = "Lost" -> {0, 2} [] OTHER -> {0}
   /\ UNCHANGED <<approval, changed, busy, after, seen>>
Repeat ==
   /\ pc = "Inspect" /\ reply = "Lost" /\ Fault = "Repeat" /\ sent = 1
   /\ sent' = 2 /\ UNCHANGED <<pc, approval, changed, busy, mode, reply, after, seen>>
Inspect ==
   /\ pc = "Inspect" /\ pc' = "Done"
   /\ after' \in {"None", "ReadLost", "Controllers", "Retired", "Unpaused", "Image"}
   /\ seen' = (mode = 2 /\ (after' = "None" \/ Fault = "Unverified"))
   /\ UNCHANGED <<approval, changed, busy, sent, mode, reply>>
Next == Review \/ Trade \/ Race \/ Reject \/ Attempt \/ Repeat \/ Inspect \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
GuardedPause ==
   /\ sent <= 1 /\ (sent = 1 => approval /\ changed = "None")
   /\ (seen => pc = "Done" /\ mode = 2 /\ after = "None" /\ sent = 1)
NeverBusy == ~(seen /\ busy /\ reply = "Accepted")
NeverLost == ~(seen /\ busy /\ reply = "Lost")
NeverUnknown == ~(pc = "Done" /\ reply = "Lost" /\ mode = 0 /\ ~seen)
NeverDrift == ~(pc = "Done" /\ after = "Controllers" /\ mode = 2 /\ ~seen)
NeverExpired == ~(pc = "Done" /\ approval /\ changed = "Expired" /\ sent = 0)
NeverLock == ~(pc = "Done" /\ approval /\ changed = "Locked" /\ sent = 0)
NeverRefused == ~(pc = "Done" /\ reply = "Denied" /\ ~seen)
======================================================================
