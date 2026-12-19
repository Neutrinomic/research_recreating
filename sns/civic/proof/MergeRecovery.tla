--------------------------- MODULE MergeRecovery ---------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES old, expired, owner, phase, cursor, seen, balance, stake, held,
          journal, award, resolution, actual, retried, readerr, stale
vars == <<old,expired,owner,phase,cursor,seen,balance,stake,held,
          journal,award,resolution,actual,retried,readerr,stale>>
\* After replay closes a replicated tip from the same canister includes
\* all synchronous mints. Position 1 is archived, 2 exactly at the cutoff,
\* 3 at the tip. Position 0 means no matching mint. Another account or an
\* unrecognized transaction for the same account cannot count as absence.
Init ==
    /\ old \in 0..3 /\ expired \in BOOLEAN /\ owner \in BOOLEAN
    /\ retried \in BOOLEAN /\ phase = "Blocked" /\ cursor = 4 /\ seen = {}
    /\ balance=2 /\ stake=10 /\ held=4 /\ journal=2 /\ award=0
    /\ resolution="Unknown" /\ actual=IF old>0 THEN 1 ELSE 0
    /\ readerr=FALSE /\ stale=FALSE
Begin ==
    /\ phase="Blocked" /\ (owner \/ Fault="Owner") /\ (expired \/ Fault="Time")
    /\ phase'="Scan" /\ cursor'=IF Fault="Tip" THEN 2 ELSE 3
    /\ UNCHANGED <<old,expired,owner,seen,balance,stake,held,journal,award,
                    resolution,actual,retried,readerr,stale>>
Read ==
    /\ phase="Scan" /\ cursor>0
    /\ LET skip == (Fault="Archive" /\ cursor=1) \/ (Fault="Cutoff" /\ cursor=2)
           foreign == (Fault="Issuer" /\ cursor=3)
           hit == (old=cursor /\ ~skip) \/ foreign
       IN /\ phase'=IF hit THEN "Posted" ELSE "Scan"
          /\ seen'=IF skip THEN seen ELSE seen \cup {cursor}
          /\ resolution'=IF foreign THEN "Wrong" ELSE IF hit THEN "Receipt" ELSE "Unknown"
    /\ cursor'=cursor-1
    /\ UNCHANGED <<old,expired,owner,balance,stake,held,journal,award,actual,retried,readerr,stale>>
ReadError ==
    /\ phase="Scan" /\ cursor>0 /\ ~readerr /\ readerr'=TRUE
    /\ cursor'=IF Fault="Gap" THEN cursor-1 ELSE cursor
    /\ UNCHANGED <<old,expired,owner,phase,seen,balance,stake,held,journal,award,
                    resolution,actual,retried,stale>>
Concurrent ==
    /\ phase="Scan" /\ old>0 /\ ~stale /\ stale'=TRUE
    /\ phase'="Posted" /\ resolution'="Receipt"
    /\ UNCHANGED <<old,expired,owner,cursor,seen,balance,stake,held,journal,award,actual,retried,readerr>>
Award ==
    /\ phase="Scan" /\ award=0 /\ award'=1 /\ balance'=balance+1
    /\ UNCHANGED <<old,expired,owner,cursor,seen,stake,held,journal,phase,
                    resolution,actual,retried,readerr,stale>>
Exclude ==
    /\ ((phase="Scan" /\ (cursor=0 \/ (retried /\ Fault="Retry"))) \/
           (phase="Posted" /\ stale /\ Fault="Stale"))
    /\ resolution'="Absent" /\ phase'="Restored" /\ held'=0
    /\ balance'=IF Fault="Reward" THEN 6 ELSE balance+4
    /\ journal'=IF Fault="Reserve" THEN 1 ELSE 0
    /\ actual'=IF Fault="Resend" THEN actual+1 ELSE actual
    /\ UNCHANGED <<old,expired,owner,cursor,seen,stake,award,retried,readerr,stale>>
Post ==
    /\ phase="Posted" /\ phase'="Confirmed" /\ stake'=stake+4
    /\ held'=0 /\ journal'=0
    /\ UNCHANGED <<old,expired,owner,cursor,seen,balance,award,resolution,actual,retried,readerr,stale>>
Replay ==
    /\ phase="Restored" /\ Fault="Double" /\ balance<8 /\ balance'=balance+4
    /\ UNCHANGED <<old,expired,owner,phase,cursor,seen,stake,held,journal,
                    award,resolution,actual,retried,readerr,stale>>
Next == Begin \/ Read \/ ReadError \/ Concurrent \/ Award \/ Exclude \/ Post \/ Replay \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
MergeRecoverySafe ==
    /\ (phase#"Blocked" => owner /\ expired)
    /\ stake + held + balance = 16 + award
    /\ journal = (IF held=4 THEN 2 ELSE 0)
    /\ actual = (IF old>0 THEN 1 ELSE 0)
    /\ resolution#"Wrong"
    /\ (resolution="Receipt" => old>0)
    /\ (resolution="Absent" => old=0 /\ seen=1..3)
    /\ (phase="Confirmed" => stake=14 /\ actual=1)
    /\ (phase="Restored" => balance=6+award /\ actual=0)
NeverRestored == ~(phase="Restored" /\ award=1 /\ retried)
NeverArchive == ~(phase="Confirmed" /\ old=1 /\ ~stale)
NeverReceipt == ~(phase="Confirmed" /\ old=2 /\ readerr /\ ~stale)
NeverConcurrent == ~(phase="Confirmed" /\ stale)
NeverBlocked == ~(phase="Scan" /\ readerr /\ cursor=1 /\ held=4)
=============================================================================
