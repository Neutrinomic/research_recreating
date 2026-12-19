---------------------------- MODULE Admission ----------------------------
EXTENDS Naturals, FiniteSets, ICRules
CONSTANT RenewLast
VARIABLES book, now, boot, reply, starts
vars == <<book, now, boot, reply, starts>>

\* J8, J17. One pool. The authenticated caller supplies the namespace.
\* Numbers increase strictly. Skipping a number retires it permanently.
Owners == {"Ada", "Bo"}
First == <<"Ada", 1>>
Second == <<"Ada", 2>>
Other == <<"Bo", 1>>
Keys == {First, Second, Other}
Original == [destination |-> "Default", expiry |-> 1]
Terms == {Original, [Original EXCEPT !.destination = "Subaccount"],
          [Original EXCEPT !.expiry = 2]}
Empty == [phase |-> "None", terms |-> Original]
Answer(k, t, result) == [key |-> k, terms |-> t, result |-> result]
Silent == Answer(First, Original, "None")

\* Count one history entry for admission and reserve one for the entire
\* remaining disposition. Permanent owner counters live outside this budget.
Budget == 4
Rows == book.rows
Pending == {k \in Keys : Rows[k].phase = "Pending"}
Final == {k \in Keys : Rows[k].phase = "Final"}
Full == book.used + Cardinality(Pending) + 2 > Budget
Init ==
    /\ book = [high |-> [u \in Owners |-> 0], used |-> 0,
               rows |-> [k \in Keys |-> Empty]]
    /\ now = 0 /\ boot = "Cold" /\ reply = Silent
    /\ starts = [k \in Keys |-> 0]

\* Consult retained terms even for expired, older or capacity-blocked IDs.
\* The fault allows the last number to be renewed with a fresh expiry.
Lookup(k, t) ==
    LET high == book.high[k[1]]
        renew == RenewLast /\ k[2] = high /\ now < t.expiry
    IN
    IF Rows[k] # Empty THEN IF Rows[k].terms = t THEN Rows[k].phase ELSE "Conflict"
    ELSE IF k[2] <= high /\ ~renew THEN "Retired"
    ELSE IF now >= t.expiry THEN "Expired"
    ELSE IF Full THEN "Busy" ELSE "Start"

\* One committed admission creates one durable workflow. starts observes
\* dispatches even after compaction and is never read to decide admission.
Submit(k, t) ==
    LET result == Lookup(k, t)
        proposed == [book EXCEPT !.high[k[1]] = k[2], !.used = @ + 1,
                      !.rows[k] = [phase |-> "Pending", terms |-> t]]
    IN /\ UNCHANGED <<now, boot>>
       /\ IF result = "Start" THEN
           \E ok \in BOOLEAN :
              /\ book' = Commit(book, proposed, ok, TRUE)
              /\ starts' = IF ok THEN [starts EXCEPT ![k] = @ + 1] ELSE starts
              /\ reply' = IF ok THEN Answer(k, t, result) ELSE Silent
          ELSE /\ reply' = Answer(k, t, result)
               /\ UNCHANGED <<book, starts>>

Finish(k) ==
    /\ k \in Pending /\ book.used < Budget
    /\ book' = [book EXCEPT !.rows[k].phase = "Final", !.used = @ + 1]
    /\ reply' = Silent /\ UNCHANGED <<now, boot, starts>>
Compact(k) ==
    /\ k \in Final /\ now >= Rows[k].terms.expiry
    /\ book' = [book EXCEPT !.rows[k] = Empty, !.used = @ - 2]
    /\ reply' = Silent /\ UNCHANGED <<now, boot, starts>>
Advance ==
    /\ now = 0 /\ now' = 1
    /\ reply' = Silent /\ UNCHANGED <<book, boot, starts>>

\* Drop the volatile reply. Record the state of Ada's first request at
\* restart for path witnesses. The durable book is the entire recovery input.
Restart ==
    /\ boot = "Cold"
    /\ boot' = IF Rows[First] = Empty /\ book.high["Ada"] = 1
               THEN "Compacted" ELSE Rows[First].phase
    /\ reply' = Silent /\ UNCHANGED <<book, now, starts>>
Next == Advance \/ Restart \/ (\E k \in Keys :
        Finish(k) \/ Compact(k) \/ (\E t \in Terms : Submit(k, t)))
Spec == Init /\ [][Next]_vars

CorrectReply ==
    LET k == reply.key
        t == reply.terms
        fresh == k[2] > book.high[k[1]]
    IN CASE reply.result = "None" -> TRUE
         [] reply.result = "Start" -> k \in Pending /\ now < t.expiry /\ Rows[k].terms = t
         [] reply.result = "Retired" -> Rows[k] = Empty /\ ~fresh
         [] reply.result = "Expired" -> fresh /\ now >= t.expiry
         [] reply.result = "Busy" -> fresh /\ now < t.expiry /\ Full
         [] reply.result = "Conflict" -> Rows[k] # Empty /\ Rows[k].terms # t
         [] OTHER -> Rows[k].phase = reply.result /\ Rows[k].terms = t
SafeAdmission ==
    /\ CorrectReply
    /\ book.used = Cardinality(Pending) + 2 * Cardinality(Final)
    /\ book.used + Cardinality(Pending) <= Budget
    /\ \A u \in Owners : book.high[u] > 0 => starts[<<u, book.high[u]>>] = 1
    /\ \A k \in Keys :
        /\ starts[k] <= 1
        /\ (starts[k] = 1 => book.high[k[1]] >= k[2])
        /\ (Rows[k] # Empty => starts[k] = 1)

NeverSharedNumber == ~(First \in Pending /\ Other \in Pending /\ Rows[First].terms # Rows[Other].terms)
NeverRetryFull == ~(boot = "Pending" /\ Full /\ now = 1 /\ reply = Answer(First, Original, "Pending"))
NeverConflict == ~(Full /\ reply.result = "Conflict" /\ Rows[reply.key].terms.destination # reply.terms.destination)
NeverBusy == ~(reply.key = Second /\ reply.result = "Busy" /\ book.high["Ada"] = 1)
NeverFinishFull == ~(book.used = Budget /\ Cardinality(Final) = 2)
NeverRenewed == ~(boot = "Compacted" /\ book.high["Ada"] = 1 /\ reply.key = First
                  /\ reply.terms.expiry > now /\ reply.result = "Retired")
NeverNextNumber == ~(boot = "Compacted" /\ Second \in Pending /\ Other \in Pending)
===========================================================================
