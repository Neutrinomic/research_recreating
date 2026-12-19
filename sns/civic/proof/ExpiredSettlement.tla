------------------------ MODULE ExpiredSettlement -------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES leg, old, clock, cursor, seen, phase, debits, paid, stale, gap, source
vars == <<leg,old,clock,cursor,seen,phase,debits,paid,stale,gap,source>>
\* Three possible receipt positions. Index 1 is archived, 2 is on the
\* timestamp cutoff (inclusive), 3 is local. Zero means no receipt.
\* A prior call either committed synchronously before the tip read, or
\* cannot commit afterwards. A competing proof can arrive during any read.
Init ==
    /\ leg \in {"Fund","Collect"} /\ old \in 0..3 /\ clock \in {22,23,24}
    /\ phase = "Blocked" /\ cursor = 4 /\ seen = {} /\ paid = FALSE
    /\ debits = IF old = 0 THEN 0 ELSE 1
    /\ stale = FALSE /\ gap = FALSE /\ source = "None"
Anchor ==
    /\ phase = "Blocked" /\ (clock >= 23 \/ Fault = "Early")
    /\ phase' = "Scan" /\ cursor' = IF Fault = "Tip" THEN 2 ELSE 3
    /\ UNCHANGED <<leg,old,clock,seen,debits,paid,stale,gap,source>>
Scan ==
    /\ phase = "Scan" /\ cursor > 0
    /\ LET skip == (cursor = 1 /\ Fault = "Archive") \/ (cursor = 2 /\ Fault = "Cutoff")
           exact == old = cursor /\ ~skip
           lookalike == Fault = "Sender" /\ cursor = 3
       IN /\ phase' = IF exact \/ lookalike THEN "Settled" ELSE "Scan"
          /\ paid' = exact \/ lookalike
          /\ source' = IF exact THEN "Receipt" ELSE IF lookalike THEN "Other" ELSE source
          /\ seen' = IF skip THEN seen ELSE seen \cup {cursor}
          /\ cursor' = cursor - 1
    /\ UNCHANGED <<leg,old,clock,debits,stale,gap>>
ReadFailure ==
    /\ phase = "Scan" /\ cursor > 0 /\ ~gap /\ gap' = TRUE
    /\ cursor' = IF Fault = "Gap" THEN cursor - 1 ELSE cursor
    /\ UNCHANGED <<leg,old,clock,seen,phase,debits,paid,stale,source>>
Race ==
    /\ phase = "Scan" /\ ~stale /\ stale' = TRUE
    /\ IF old > 0 THEN /\ phase' = "Settled" /\ paid' = TRUE /\ source' = "Receipt"
       ELSE /\ phase' = "NewHold" /\ paid' = FALSE /\ source' = "Renewed"
            /\ cursor = 0
    /\ UNCHANGED <<leg,old,clock,cursor,seen,debits,gap>>
Renew ==
    /\ ((phase = "Scan" /\ cursor = 0) \/ (stale /\ Fault = "Stale" /\ phase = "Settled"))
    /\ phase' = "NewHold" /\ paid' = FALSE
    /\ source' = IF Fault = "Terms" THEN "Changed" ELSE "Renewed"
    /\ UNCHANGED <<leg,old,clock,cursor,seen,debits,stale,gap>>
Send ==
    /\ phase = "NewHold" /\ phase' = "Await"
    /\ debits' = debits + 1
    /\ UNCHANGED <<leg,old,clock,cursor,seen,paid,stale,gap,source>>
Recover ==
    /\ phase = "Await" /\ phase' = "Settled" /\ paid' = TRUE
    /\ debits' = IF Fault = "Replay" THEN debits + 1 ELSE debits
    /\ UNCHANGED <<leg,old,clock,cursor,seen,stale,gap,source>>
Next == Anchor \/ Scan \/ ReadFailure \/ Race \/ Renew \/ Send \/ Recover \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
ExpiredSafe ==
    /\ (phase # "Blocked" => clock >= 23)
    /\ debits <= 1 /\ (paid => debits = 1)
    /\ (source = "Renewed" => old = 0 /\ seen = 1..3)
    /\ (source = "Receipt" => old > 0)
    /\ source \notin {"Other","Changed"}
NeverFund == ~(paid /\ leg = "Fund" /\ old = 0 /\ clock = 24)
NeverCollect == ~(paid /\ leg = "Collect" /\ old = 0 /\ clock = 23)
NeverArchived == ~(paid /\ old = 1 /\ ~stale)
NeverBoundary == ~(paid /\ old = 2 /\ ~stale)
NeverTip == ~(paid /\ old = 3 /\ ~stale)
NeverStale == ~(paid /\ old > 0 /\ stale)
NeverConcurrent == ~(paid /\ stale /\ old = 0)
NeverRetry == ~(paid /\ gap /\ old = 0)
=============================================================================
