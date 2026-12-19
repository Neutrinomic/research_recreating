--------------------------- MODULE Settlement ---------------------------
EXTENDS Naturals, ICRules
CONSTANT ReleaseOnTimeout
VARIABLES local, ledger, blocked, restarted
vars == <<local, ledger, blocked, restarted>>
Legs == {"Output", "Refund"}
Gross == 2
Fee == 1
Ready == [state |-> "Reserved", reserve |-> Gross, free |-> 0, spent |-> 0,
          sent |-> 0, confirmed |-> 0, recovered |-> FALSE]
Init ==
    /\ local = [k \in Legs |-> Ready]
    /\ ledger = [k \in Legs |-> "Undecided"]
    /\ blocked = FALSE /\ restarted = FALSE

\* The local worker can hold a leg. Only a committed send reaches the ledger.
Dispatch(k) ==
    /\ local[k].state = "Reserved" /\ ~blocked
    /\ \E ok \in BOOLEAN :
        local' = IF Dispatched(TRUE, 0, ok, TRUE)
                 THEN [local EXCEPT ![k].state = "InFlight", ![k].sent = @ + 1]
                 ELSE local
    /\ UNCHANGED <<ledger, blocked, restarted>>
ChangeHold ==
    /\ blocked' = ~blocked
    /\ UNCHANGED <<local, ledger, restarted>>

\* Ledger truth is private. A peer can decide after timeout or worker restart.
Peer(k) ==
    /\ local[k].sent > 0 /\ ledger[k] = "Undecided"
    /\ \E verdict \in {"Paid", "Rejected"} :
       \E ok \in BOOLEAN : ledger' = Commit(ledger, [ledger EXCEPT ![k] = verdict], ok, TRUE)
    /\ UNCHANGED <<local, blocked, restarted>>

Release(r) == [r EXCEPT !.state = "Released", !.reserve = 0, !.free = Gross]
Unknown(r) == [r EXCEPT !.state = "Unknown"]
Timeout(k) ==
    /\ local[k].state = "InFlight"
    /\ local' = [local EXCEPT ![k] = IF ReleaseOnTimeout THEN Release(@) ELSE Unknown(@)]
    /\ UNCHANGED <<ledger, blocked, restarted>>
Restart ==
    /\ ~restarted /\ restarted' = TRUE
    /\ local' = [k \in Legs |-> IF local[k].state = "InFlight" THEN Unknown(local[k]) ELSE local[k]]
    /\ UNCHANGED <<ledger, blocked>>
Final(r, v) ==
    IF v = "Paid" THEN [r EXCEPT !.state = "Delivered", !.reserve = 0, !.confirmed = Gross - Fee]
    ELSE Release(r)
\* Trapped callback cleanup keeps the hold. A later receipt can resolve it.
Reply(k) ==
    /\ local[k].state = "InFlight" /\ ledger[k] # "Undecided"
    /\ \E ok \in BOOLEAN :
       local' = [local EXCEPT ![k] = HandleResponse(@, Final(@, ledger[k]), Unknown, TRUE, ok, TRUE)]
    /\ UNCHANGED <<ledger, blocked, restarted>>
Reconcile(k) ==
    /\ local[k].state = "Unknown" /\ ledger[k] # "Undecided"
    /\ local' = [local EXCEPT ![k] = [Final(@, ledger[k]) EXCEPT !.recovered = restarted]]
    /\ UNCHANGED <<ledger, blocked, restarted>>

\* A competing request can consume a released balance. Reserved funds are excluded.
Spend(k) ==
    /\ local[k].free >= Gross
    /\ local' = [local EXCEPT ![k].free = @ - Gross, ![k].spent = @ + Gross]
    /\ UNCHANGED <<ledger, blocked, restarted>>

Next == ChangeHold \/ Restart \/ (\E k \in Legs :
        Dispatch(k) \/ Peer(k) \/ Timeout(k) \/ Reply(k) \/ Reconcile(k) \/ Spend(k))
Spec == Init /\ [][Next]_vars

Settled(k) == local[k].state \in {"Released", "Delivered"}
Correct(k) ==
    LET r == local[k] IN
    /\ r.sent <= 1
    /\ r.reserve = (IF Settled(k) THEN 0 ELSE Gross)
    /\ (r.state = "Delivered" => ledger[k] = "Paid")
    /\ (r.state = "Released" => ledger[k] = "Rejected")
    /\ (ledger[k] = "Paid" => r.free + r.spent = 0)
    /\ r.confirmed = (IF r.state = "Delivered" THEN Gross - Fee ELSE 0)
    /\ r.reserve + r.free + r.spent + r.confirmed + (IF r.confirmed > 0 THEN Fee ELSE 0) = Gross
SafeSettlement == \A k \in Legs : Correct(k)

NeverHeld == ~(blocked /\ local["Refund"].state = "Reserved" /\ Settled("Output"))
NeverUncertain == ~(ledger["Output"] = "Paid" /\ local["Output"].state = "Unknown" /\ Settled("Refund"))
NeverBothPaid == ~(\A k \in Legs : local[k].state = "Delivered")
NeverReleasedSpend == ~(local["Refund"].spent = Gross /\ local["Output"].state = "Delivered")
NeverRecovered == ~(local["Output"].recovered /\ local["Output"].state = "Delivered" /\ Settled("Refund"))
NeverRestarted == ~(restarted /\ local["Output"].state = "Unknown" /\ ledger["Output"] = "Paid")
=========================================================================
