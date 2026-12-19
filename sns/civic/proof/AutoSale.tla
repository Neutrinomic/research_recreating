------------------------------ MODULE AutoSale ------------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES target, due, phase, progress, reading, credit, event
vars == <<target, due, phase, progress, reading, credit, event>>
Buyers == 1..2
Workers == {"manual", "timer"}
Init ==
    /\ target \in BOOLEAN /\ due = FALSE /\ phase = "Open"
    /\ progress = [i \in Buyers |-> "Waiting"]
    /\ reading = [i \in Workers |-> 0]
    /\ credit = [i \in Buyers |-> 0] /\ event = "Init"
Expire ==
    /\ ~due /\ due' = TRUE /\ event' = "Due"
    /\ UNCHANGED <<target, phase, progress, reading, credit>>
Close ==
    /\ phase = "Open"
    /\ (due \/ Fault = "Early")
    /\ phase' = IF target THEN "Committed" ELSE "Aborted"
    /\ event' = "Close"
    /\ UNCHANGED <<target, due, progress, reading, credit>>
\* Each abstract admission is one bounded batch member. Queue pressure
\* leaves the unadmitted buyer eligible for the next turn.
Settle(i) ==
    /\ phase = "Committed" /\ progress[i] \in {"Waiting", "Held"}
    /\ progress' = [progress EXCEPT ![i] = IF @ = "Waiting" THEN "Held" ELSE "Swept"]
    /\ event' = "Settle"
    /\ UNCHANGED <<target, due, phase, reading, credit>>
Launch ==
    /\ phase = "Committed"
    /\ ((\A i \in Buyers : progress[i] = "Swept") \/ Fault = "Partial")
    /\ phase' = "Live" /\ event' = "Activate"
    /\ UNCHANGED <<target, due, progress, reading, credit>>
\* An independent read per worker can straddle the other worker's
\* admission, or even its completed payment. Both read generation zero.
Read(w,i) ==
    /\ reading[w] = 0 /\ progress[i] = "Waiting"
    /\ (phase = "Aborted" \/ (Fault = "Both" /\ phase = "Committed"))
    /\ reading' = [reading EXCEPT ![w] = i] /\ event' = "Read"
    /\ UNCHANGED <<target, due, phase, progress, credit>>
Admit(w) ==
    LET i == reading[w] IN
    /\ i # 0
    /\ reading' = [reading EXCEPT ![w] = 0]
    /\ \E ok \in BOOLEAN :
        LET valid == progress[i] = "Waiting" \/ (Fault = "Stale" /\ progress[i] = "Done")
        IN /\ progress' = IC!Commit(progress,[progress EXCEPT ![i] = "Refund"],ok,valid)
           /\ event' = IF ~valid THEN "Stale" ELSE IF ~ok THEN "Busy" ELSE w
    /\ UNCHANGED <<target, due, phase, credit>>
Post(i) ==
    /\ progress[i] = "Refund"
    /\ progress' = [progress EXCEPT ![i] = "Unconfirmed"]
    /\ credit' = [credit EXCEPT ![i] = @ + 1]
    /\ event' = "Posted"
    /\ UNCHANGED <<target, due, phase, reading>>
Receipt(i) ==
    /\ progress[i] = "Unconfirmed"
    /\ progress' = [progress EXCEPT ![i] = "Done"]
    /\ event' = "Receipt"
    /\ UNCHANGED <<target, due, phase, reading, credit>>
Next == Expire \/ Close \/ Launch
    \/ (\E i \in Buyers : Settle(i) \/ Post(i) \/ Receipt(i)
                         \/ (\E w \in Workers : Read(w,i)))
    \/ (\E w \in Workers : Admit(w)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
AutoSaleSafe ==
    /\ (phase # "Open" => due)
    /\ (phase = "Live" => target /\ \A i \in Buyers : progress[i] = "Swept")
    /\ \A i \in Buyers :
       /\ (progress[i] \in {"Held","Swept"} => phase \in {"Committed","Live"} /\ target)
       /\ (progress[i] \in {"Refund","Unconfirmed","Done"} => phase = "Aborted" /\ ~target)
       /\ credit[i] = (IF progress[i] \in {"Unconfirmed","Done"} THEN 1 ELSE 0)
NeverActivated == phase # "Live"
NeverTimer == event # "timer"
NeverManual == event # "manual"
NeverStale == ~(event = "Stale" /\ credit[1] = 1 /\ progress[1] = "Done")
NeverBusy == ~(event = "Busy" /\ progress[1] = "Waiting")
NeverHeld == ~(progress[1] = "Unconfirmed" /\ progress[2] = "Done")
NeverReturned == ~(\A i \in Buyers : progress[i] = "Done")
=============================================================================
