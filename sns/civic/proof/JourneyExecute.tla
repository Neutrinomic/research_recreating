--------------------------- MODULE JourneyExecute ---------------------------
EXTENDS Naturals, FiniteSets
IC == INSTANCE ICRules
CONSTANT Fault
\* The path monitor remembers a stalled CIV grant, then independent ICP
\* and fee execution before recovery, then a refusal on the rolling cap.
VARIABLES now, stage, charge, hold, firstAt, revision, path
vars == <<now, stage, charge, hold, firstAt, revision, path>>

\* One grant unit is 5% of its own opening treasury. A, B and I are
\* adopted at second zero. A's first transfer at the unlock is blocked.
\* A later vote approves C and a second revision six days after the first.
Day == 86400
Window == 7 * Day
Reopen == Day + 300 + Window
Times == {0, Day, Day + 300, Day + 360, 7 * Day, Reopen - 1, Reopen}
Assets == {"CIV", "ICP"}
Grants == {"A", "B", "I", "C"}
Asset(g) == IF g = "I" THEN "ICP" ELSE "CIV"
Unlock(g) == IF g = "C" THEN 7 * Day ELSE Day
Live(start) == start <= now /\ now < start + Window
Paid(a) == {g \in Grants : Asset(g) = a /\ charge[g] # 0}
Recent(a) == {g \in Paid(a) : now < charge[g] + Window}
Held(a) == {g \in Grants : Asset(g) = a /\ stage[g] \in {"Blocked", "Sent"}}

Init ==
    /\ now = 0 /\ firstAt = 0 /\ revision = 0 /\ path = "Begin"
    /\ stage = [g \in Grants |-> "Idle"]
    /\ charge = [g \in Grants |-> 0]
    /\ hold = [a \in Assets |-> ""]

Tick ==
    /\ now' \in Times /\ now' > now
    /\ UNCHANGED <<stage, charge, hold, firstAt, revision, path>>

\* After a successful balance read, make one atomic admission decision.
\* Keep both the visible execution stage and the asset's reservation.
Limit(a) == Cardinality(IF Fault = "Sticky" THEN Paid(a) ELSE Recent(a)) >= 2
Start(g) ==
    /\ stage[g] = "Idle" /\ Live(Unlock(g))
    /\ hold[Asset(g)] = "" /\ ~Limit(Asset(g))
    /\ Fault # "Global" \/ (\A a \in Assets : hold[a] = "")
    /\ hold' = [hold EXCEPT ![Asset(g)] = g]
    /\ stage' = [stage EXCEPT ![g] = IF g = "A" /\ now = Day THEN "Blocked" ELSE "Sent"]
    /\ path' = IF g = "A" /\ now = Day /\ stage["I"] = "Idle" /\ revision = 0
               THEN "Waiting" ELSE path
    /\ UNCHANGED <<now, charge, firstAt, revision>>

\* Observe a genuine refusal of the later proposal before the window rolls.
RefuseC ==
    /\ path = "Retried" /\ stage["C"] = "Idle" /\ Live(Unlock("C"))
    /\ hold["CIV"] = "" /\ Limit("CIV")
    /\ path' = "Capped" /\ UNCHANGED <<now, stage, charge, hold, firstAt, revision>>

Retry ==
    /\ stage["A"] = "Blocked" /\ now >= Day + 300 /\ now < Day + 23 * 3600
    /\ stage' = [stage EXCEPT !["A"] = "Sent"]
    /\ path' = IF path = "Waiting" /\ stage["I"] = "Done" /\ revision = 1
               THEN "Retried" ELSE path
    /\ UNCHANGED <<now, charge, hold, firstAt, revision>>

\* A verified receipt can arrive after expiry. A trap leaves both
\* owners unchanged. No receipt is assumed for an unresolved payment.
Account(g) ==
    /\ stage[g] = "Sent" /\ hold[Asset(g)] = g
    /\ \E ok \in BOOLEAN :
        /\ hold' = IC!Commit(hold, [hold EXCEPT ![Asset(g)] = ""], ok, TRUE)
        /\ charge' = IC!Commit(charge, [charge EXCEPT ![g] = now], ok, TRUE)
        /\ stage' = IC!Commit(stage, [stage EXCEPT ![g] = "Done"], ok, TRUE)
    /\ UNCHANGED <<now, firstAt, revision, path>>

\* The second fee vote can only be filed at day one if the first
\* revision has taken effect by then. It cannot be pre-authorized.
Fee(r) ==
    /\ r = revision /\ Live(IF r = 0 THEN Day ELSE 7 * Day)
    /\ r = 0 \/ firstAt = Day
    /\ Fault # "Freeze" \/ revision = 0
    /\ firstAt' = IF r = 0 THEN now ELSE firstAt
    /\ revision' = revision + 1
    /\ UNCHANGED <<now, stage, charge, hold, path>>

Next == Tick \/ Retry \/ RefuseC \/ (\E g \in Grants : Start(g) \/ Account(g))
        \/ (\E r \in 0..1 : Fee(r)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Check that the actual next step is possible in EVERY eligible state.
\* Derive eligibility from the executions and dated receipts independently
\* of the admission lock and budget guard. No scheduler fairness is assumed.
Eligible(g) ==
    /\ stage[g] = "Idle"
    /\ IF g = "C" THEN 7 * Day <= now /\ now < 14 * Day
       ELSE Day <= now /\ now < 8 * Day
    /\ Held(Asset(g)) = {} /\ Cardinality(Recent(Asset(g))) < 2
ExecutionAvailable ==
    /\ \A a \in Assets :
         /\ Held(a) = (IF hold[a] = "" THEN {} ELSE {hold[a]})
         /\ Cardinality(Recent(a)) + Cardinality(Held(a)) <= 2
    /\ \A g \in Grants :
         /\ (ENABLED Start(g)) = Eligible(g)
         /\ (ENABLED (Account(g) /\ stage'[g] = "Done")) = (stage[g] = "Sent")
         /\ (stage[g] = "Done") = (charge[g] # 0)
    /\ (ENABLED Retry) = (stage["A"] = "Blocked" /\ now \in {Day + 300, Day + 360})
    /\ (ENABLED Fee(0)) = (revision = 0 /\ Day <= now /\ now < 8 * Day)
    /\ (ENABLED Fee(1)) = (revision = 1 /\ firstAt = Day /\ 7 * Day <= now /\ now < 14 * Day)

NeverIndependent == ~(path = "Waiting" /\ stage["A"] = "Blocked" /\ stage["I"] = "Done" /\ revision = 1
                      /\ stage["B"] = "Idle" /\ ~(ENABLED Start("B")))
NeverReopened == ~(path = "Capped" /\ now = Reopen /\ revision = 2 /\ charge["A"] = Day + 300
                  /\ charge["B"] = Day + 360 /\ charge["I"] = Day
                  /\ charge["C"] = Reopen /\ Recent("CIV") = {"B", "C"})
============================================================================
