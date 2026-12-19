--------------------------- MODULE PayoutWake ---------------------------
EXTENDS Naturals
CONSTANT AllowUncertain
VARIABLES phase, active, busy, pending, cursor, again, restored, wrong, delayed
v == <<phase, active, busy, pending, cursor, again, restored, wrong, delayed>>
Slots == 1..4
Ready(i) == phase[i] = "Reserved"
Init ==
  /\ phase = <<"Stale", "Unknown", "FeeHold", "Reserved">>
  /\ active \in BOOLEAN /\ busy \in BOOLEAN /\ pending = TRUE
  /\ cursor = 1 /\ again = FALSE /\ restored = FALSE
  /\ wrong = FALSE /\ delayed = FALSE
\* Notifications never rewind an unfinished sweep. Another pass covers the
\* portion behind the cursor. A capacity stall preserves the cursor.
Mark == /\ pending' = TRUE /\ again' = pending /\ cursor' = IF pending THEN cursor ELSE 1
Pass ==
  /\ pending /\ active /\ ~busy
  /\ LET admit == Ready(cursor) \/ (AllowUncertain /\ phase[cursor] = "Unknown")
     IN /\ phase' = IF admit THEN [phase EXCEPT ![cursor] = "Assigned"] ELSE phase
        /\ wrong' = (wrong \/ (admit /\ ~Ready(cursor)))
        /\ busy' = admit
  /\ cursor' = IF cursor = 4 THEN 1 ELSE cursor + 1
  /\ pending' = (cursor < 4 \/ again)
  /\ again' = (cursor < 4 /\ again)
  /\ UNCHANGED <<active, restored, delayed>>
NoSend ==
  /\ phase[1] = "Stale" /\ phase' = [phase EXCEPT ![1] = "Reserved"]
  /\ Mark /\ delayed' = (cursor > 1)
  /\ UNCHANGED <<active, busy, restored, wrong>>
Open == /\ ~active /\ active' = TRUE /\ Mark
        /\ UNCHANGED <<phase, busy, restored, wrong, delayed>>
Release == /\ busy /\ busy' = FALSE
           /\ UNCHANGED <<phase, active, pending, cursor, again, restored, wrong, delayed>>
Rebind ==
  /\ ~restored /\ restored' = TRUE /\ pending' = TRUE /\ again' = FALSE /\ cursor' = 1
  /\ UNCHANGED <<phase, active, busy, wrong, delayed>>
Next == Pass \/ NoSend \/ Open \/ Release \/ Rebind \/ UNCHANGED v
Spec == Init /\ [][Next]_v
SafeWake == /\ ~wrong /\ phase[2] = "Unknown" /\ phase[3] = "FeeHold"
            /\ (\A i \in Slots: (active /\ Ready(i)) => (pending /\ (cursor <= i \/ again)))
            /\ (again => pending)
NeverLate == ~(delayed /\ phase[1] = "Assigned")
NeverRecovered == ~(restored /\ phase[1] = "Assigned" /\ phase[4] = "Assigned" /\ ~pending)
NeverBusy == ~(busy /\ pending /\ cursor > 1)
NeverIdle == ~(active /\ ~busy /\ ~pending)
=========================================================================
