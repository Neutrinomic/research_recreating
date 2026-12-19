------------------------------ MODULE Queue ------------------------------
EXTENDS Naturals, FiniteSets
IC == INSTANCE ICRules
CONSTANT TrapOnBusy
VARIABLES image, event, refused
vars == <<image, event, refused>>

\* Three owners with at most one payment apiece compete for two pending
\* slots. Each accepted payment reserves one terminal record. A balance
\* read is optional and can start before another owner fills the queue.
Owners == 1..3
Limit == 2
Free == Owners \ (image.held \cup image.paid)
Busy == Cardinality(image.pending) = Limit
Init ==
    /\ image = [reads |-> {}, held |-> {}, pending |-> {}, paid |-> {},
                logged |-> 0, reserved |-> 0]
    /\ event = "Initial" /\ refused = {}

BeginRead(i) ==
    /\ i \in Free \ image.reads
    /\ image' = [image EXCEPT !.reads = @ \cup {i}]
    /\ event' = "Reading" /\ UNCHANGED refused

\* A successful admission and both journal changes commit together.
\* The fault lets a full queue trap in the later Takt send. IC rollback
\* then also discards cleanup of any lock established before the await.
Submit(i) ==
    /\ i \in Free
    /\ LET entered == [image EXCEPT !.reads = @ \ {i},
                            !.pending = @ \cup {i}, !.held = @ \cup {i},
                            !.logged = @ + 1, !.reserved = @ + 1]
           clean == [image EXCEPT !.reads = @ \ {i}]
           trap == Busy /\ TrapOnBusy
       IN /\ image' = IC!Commit(image, IF Busy /\ ~trap THEN clean ELSE entered, ~trap, TRUE)
          /\ event' = IF ~Busy THEN "Accepted" ELSE IF trap THEN "Trap"
                      ELSE IF i \in image.reads THEN "ReadRefused" ELSE "Refused"
          /\ refused' = IF Busy THEN refused \cup {i} ELSE refused

\* Completion represents an authenticated exact receipt, possibly after
\* recovery. No completion or release is forced by passage of time.
Finish(i) ==
    /\ i \in image.pending
    /\ image' = [image EXCEPT !.pending = @ \ {i}, !.held = @ \ {i},
                         !.paid = @ \cup {i}, !.logged = @ + 1, !.reserved = @ - 1]
    /\ event' = "Paid" /\ UNCHANGED refused
Next == (\E i \in Owners : BeginRead(i) \/ Submit(i) \/ Finish(i)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

RecordedSafe ==
    /\ image.reads \subseteq Free
    /\ image.held = image.pending /\ Cardinality(image.pending) <= Limit
    /\ image.held \intersect image.paid = {}
    /\ image.logged = Cardinality(image.held) + 2 * Cardinality(image.paid)
    /\ image.reserved = Cardinality(image.held)
    /\ event # "Trap"
    /\ (event \in {"Refused", "ReadRefused"} => Busy /\ image.reads = {})

NeverFull == ~(Busy /\ event = "Accepted")
NeverRefused == ~(event = "Refused")
NeverReadReleased == ~(event = "ReadRefused" /\ image.reads = {})
NeverRecovered == ~(refused # {} /\ image.paid = Owners)
=============================================================================
