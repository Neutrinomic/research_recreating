-------------------------- MODULE CreatorExit --------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES tries, rights, ordinaryPending, high, phase, seq, free, paid,
          reserved, grant, stale, refused, verified, bad
history == <<tries, rights, ordinaryPending, high>>
funds == <<seq, free, paid, reserved>>
vars == <<history, phase, funds, grant, stale, refused, verified, bad>>

Init ==
  /\ tries \in {3,4} /\ rights \in 0..1 /\ ordinaryPending \in BOOLEAN
  /\ high = 7 /\ seq = 0 /\ free = 8 /\ paid = 0 /\ reserved = 0
  /\ phase = "Review" /\ grant = 0 /\ stale = FALSE /\ refused = FALSE
  /\ verified = FALSE /\ bad = FALSE

Eligible == tries = 4 /\ rights = 0 /\ ~ordinaryPending
Approve ==
  /\ phase = "Review" /\ grant = 0 /\ seq < 2
  /\ grant' = seq+1
  /\ UNCHANGED <<history,phase,funds,stale,refused,verified,bad>>
Drift ==
  /\ phase = "Review" /\ grant > 0 /\ ~stale /\ stale' = TRUE
  /\ UNCHANGED <<history,phase,funds,grant,refused,verified,bad>>
Send ==
  /\ phase = "Review" /\ seq < 2
  /\ Dispatched(TRUE,0, (Eligible \/ Fault = "claims")
     /\ (grant = seq+1 \/ Fault = "approval")
     /\ (~stale \/ Fault = "stale"), TRUE)
  /\ phase' = "Unknown" /\ seq' = seq+1 /\ grant' = 0
  /\ reserved' = IF Fault = "partial" THEN free-1 ELSE free
  /\ free' = 0 /\ high' = IF Fault = "ordinary" THEN high+1 ELSE high
  /\ bad' = (~Eligible \/ stale \/ grant # seq+1)
  /\ UNCHANGED <<tries,rights,ordinaryPending,stale,refused,verified,paid>>
Observe ==
  /\ phase = "Unknown" /\ phase' = "Pending"
  /\ UNCHANGED <<history,funds,grant,stale,refused,verified,bad>>
Reject ==
  /\ phase = "Unknown" /\ phase' = "Review" /\ refused' = TRUE
  /\ free' = reserved /\ reserved' = 0
  /\ UNCHANGED <<history,seq,grant,stale,verified,bad,paid>>
Ambiguous ==
  /\ phase = "Pending" /\ Fault = "resend" /\ phase' = "Review"
  /\ free' = reserved /\ reserved' = 0 /\ bad' = TRUE
  /\ UNCHANGED <<history,seq,grant,stale,refused,verified,paid>>
Reconcile ==
  /\ phase = "Pending" /\ phase' = "Paid"
  /\ paid' = reserved /\ reserved' = 0
  /\ verified' = (Fault # "evidence")
  /\ UNCHANGED <<history,seq,free,grant,stale,refused,bad>>
Next == Approve \/ Drift \/ Send \/ Observe \/ Reject \/ Ambiguous \/ Reconcile \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

SafeCreatorExit ==
  /\ high = 7 /\ ~bad /\ free + reserved + paid = 8
  /\ paid \in {0,8} /\ (paid > 0 => verified /\ phase = "Paid")
  /\ (phase \in {"Pending","Unknown"} => (reserved = 8 /\ grant = 0))
NeverPending == phase # "Pending"
NeverBlocked == ~(stale /\ grant > 0)
NeverPaid == paid = 0
NeverRetried == ~(seq = 2 /\ paid = 8 /\ refused)
============================================================================
