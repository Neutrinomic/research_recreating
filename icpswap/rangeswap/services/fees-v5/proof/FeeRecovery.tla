------------------------------ MODULE FeeRecovery ------------------------------
EXTENDS Naturals
CONSTANT Bug
VARIABLES source, phase, stale, expired, seen, attempts, paid, blocked, eligible
vars == <<source,phase,stale,expired,seen,attempts,paid,blocked,eligible>>
Init ==
    /\ source \in {"Pool","Wallet"}
    /\ phase = "Scan" /\ expired = FALSE /\ stale = FALSE
    /\ seen = FALSE /\ attempts = 0 /\ paid = 0 /\ blocked = FALSE
    /\ eligible \in BOOLEAN
Dispatch ==
    /\ phase = "Scan"
    /\ IF source = "Pool" /\ ~eligible
       THEN /\ phase' = "Skipped" /\ attempts' = 0
       ELSE /\ phase' = "Pending" /\ attempts' = attempts + 1
    /\ UNCHANGED <<source,stale,expired,seen,paid,blocked,eligible>>
Expire ==
    /\ phase = "Pending" /\ ~expired
    /\ expired' = TRUE
    /\ UNCHANGED <<source,phase,stale,seen,attempts,paid,blocked,eligible>>
TakeOver ==
    /\ phase = "Pending" /\ expired /\ ~stale
    /\ stale' = TRUE
    /\ phase' = IF Bug THEN "Scan" ELSE phase
    /\ UNCHANGED <<source,expired,seen,attempts,paid,blocked,eligible>>
Commit ==
    /\ phase = "Pending" /\ ~seen
    /\ seen' = TRUE
    /\ UNCHANGED <<source,phase,stale,expired,attempts,paid,blocked,eligible>>
Confirm ==
    /\ phase = "Pending" /\ seen
    /\ phase' = "Paid" /\ paid' = IF source = "Pool" THEN 90 ELSE 98
    /\ UNCHANGED <<source,stale,expired,seen,attempts,blocked,eligible>>
Reject ==
    /\ phase = "Pending" /\ ~blocked
    /\ blocked' = TRUE
    /\ UNCHANGED <<source,phase,stale,expired,seen,attempts,paid,eligible>>
Cancel ==
    /\ phase = "Scan" /\ phase' = "Cancelled"
    /\ UNCHANGED <<source,stale,expired,seen,attempts,paid,blocked,eligible>>
Next == Dispatch \/ Expire \/ TakeOver \/ Commit \/ Confirm \/ Reject \/ Cancel \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeRecovery ==
    /\ attempts <= 1
    /\ (attempts = 1 => phase \in {"Pending","Paid"})
    /\ (source = "Pool" /\ ~eligible => attempts = 0)
    /\ (paid > 0 => seen /\ phase = "Paid")
    /\ (stale => expired)
    /\ (phase = "Paid" => IF source = "Pool" THEN paid = 90 ELSE paid = 98)
NeverStale == ~(stale /\ blocked /\ phase = "Pending" /\ ~seen)
NeverPaid == ~(stale /\ blocked /\ source = "Pool" /\ phase = "Paid")
NeverTransfer == ~(source = "Wallet" /\ phase = "Paid" /\ stale)
NeverSkipped == phase # "Skipped"
NeverCancel == phase # "Cancelled"
=============================================================================
