------------------------------ MODULE Recorded ------------------------------
EXTENDS Naturals, Sequences, FiniteSets
R == INSTANCE Rechain
T == INSTANCE TaktRemote
P == INSTANCE Recovery
IC == INSTANCE ICRules
CONSTANT SplitOnBusy
VARIABLES image, phase, task, peer, debits, event
vars == <<image, phase, task, peer, debits, event>>

\* One approved obligation, plus competing appends on the same recorded chain.
\* A public tag represents the commitment to the immutable request. The
\* private peer request is retained across waits. The operation key is 7.
Request == [id |-> 7, peer |-> "ledger", owner |-> "buyer", amount |-> 2,
            fee |-> 1, memo |-> 42, expires |-> 1]
Other == [Request EXCEPT !.memo = 41]
Hold == [op |-> "Hold", id |-> 7, tag |-> 42, bytes |-> 2]
Close == [op |-> "Close", id |-> 7, tag |-> 42, bytes |-> 3]
Note(n) == [op |-> "Other", id |-> 0, tag |-> 0, bytes |-> n]
Owners == <<"funds", "receipt">>
Initial == [funds |-> [free |-> 3, held |-> 0, paid |-> 0],
            receipt |-> [status |-> "Open", tag |-> 0], neighbor |-> 9]
Gross == Request.amount + Request.fee
Status == image.memory.receipt.status

\* Two independent Store owners. A refusal by the second discards the
\* prepared funds change. Neither owner reads its sibling or workflow.
Reduce(owner, row, a) ==
    IF a.op = "Other" THEN R!Accept(row)
    ELSE IF owner = "funds" THEN
       IF a.op = "Hold" THEN
          IF row.free >= Gross THEN R!Accept([row EXCEPT !.free = @-Gross, !.held = @+Gross])
          ELSE R!Refuse("Insufficient")
       ELSE IF row.held = Gross THEN R!Accept([row EXCEPT !.held = @-Gross, !.paid = @+Gross])
            ELSE R!Refuse("No hold")
    ELSE IF a.id # Request.id \/ a.tag # Request.memo THEN R!Refuse("Wrong operation")
    ELSE IF row.status = "Open" /\ a.op = "Hold" THEN
       R!Accept([status |-> "Held", tag |-> a.tag])
    ELSE IF row.status = "Held" /\ a.op = "Close" /\ row.tag = a.tag THEN
       R!Accept([row EXCEPT !.status = "Paid"])
    ELSE R!Refuse("Stale")

RECURSIVE Bytes(_)
Bytes(log) == IF Len(log) = 0 THEN 0 ELSE Head(log).bytes + Bytes(Tail(log))
Fits(log, reserve) ==
    /\ Len(log) + reserve <= 3
    /\ Bytes(log) + reserve * Close.bytes <= 7
Admission(a) ==
    LET need == IF a.op = "Hold" \/ (Status = "Held" /\ a.op # "Close") THEN 1 ELSE 0
    IN Fits(Append(image.history, a), need)

Init ==
    /\ image = R!Start(Initial) /\ phase = "Idle"
    /\ task = T!Calling /\ peer = P!Open /\ debits = 0 /\ event = "Start"

\* A Takt Local result may exceed its storage bound AFTER recorded dispatch.
\* A host trap instead rolls the entire turn back. SplitOnBusy mimics a
\* separate Store transition followed by a failed independent chain append.
Write(a, next, blocked) ==
    /\ UNCHANGED <<task, peer, debits>>
    /\ \E outcome \in {"Return", "Trap", "StorageLimit"} :
         LET r == R!Dispatch(image, Owners, a, Reduce, Admission(a), FALSE)
             split == SplitOnBusy /\ r.kind = "busy" /\ a.op = "Hold"
             applied == R!Transition(image.memory, Owners, a, Reduce, FALSE)
             proposed == IF split THEN [image EXCEPT !.memory = applied.state] ELSE r.state
             success == r.kind = "commit"
             following == IF ~success THEN phase ELSE
                          IF outcome = "StorageLimit" THEN blocked ELSE next
             returns == outcome # "Trap"
         IN /\ image' = IC!Commit(image, proposed, returns, TRUE)
            /\ phase' = IC!Commit(phase, following, returns, TRUE)
            /\ event' = IF success THEN outcome ELSE r.kind

\* A blocked result can be reconstructed only from the committed operation.
\* A caller choosing an unrelated tag must leave the block in place.
Resume ==
    /\ phase \in {"HoldBlocked", "CloseBlocked"}
    /\ \E tag \in {41,42} :
         LET correct == image.memory.receipt.tag = tag
         IN /\ phase' = IF ~correct THEN phase ELSE
                        IF phase = "HoldBlocked" THEN "Ready" ELSE "Done"
            /\ event' = IF correct THEN "Resumed" ELSE "BadResult"
    /\ UNCHANGED <<image, task, peer, debits>>

Send ==
    /\ phase = "Ready" /\ phase' = "Waiting"
    /\ task' = T!Calling /\ event' = "Sent"
    /\ UNCHANGED <<image, peer, debits>>

Timeout ==
    /\ phase = "Waiting" /\ task.phase = "calling"
    /\ task' = T!Deadline(task) /\ event' = "Timeout"
    /\ UNCHANGED <<image, phase, peer, debits>>

\* One peer application and any number of identical duplicate deliveries
\* within the deduplication window. A deadline cannot revoke an old call.
Deliver ==
    /\ phase = "Waiting" /\ task.awaiting
    /\ LET r == P!Receive(peer, Request, 0, TRUE)
       IN /\ peer' = r.row /\ debits' = IF r.apply THEN debits+1 ELSE debits
          /\ event' = IF ~r.apply THEN "Duplicate" ELSE
                       IF task.uncertain THEN "Late" ELSE "Applied"
    /\ UNCHANGED <<image, phase, task>>

Reply ==
    /\ phase = "Waiting" /\ task.awaiting /\ peer # P!Open
    /\ \E received \in BOOLEAN :
        /\ task' = T!Reply(task, received, FALSE)
        /\ phase' = IF received THEN "Verified" ELSE phase
        /\ event' = IF received THEN "Reply" ELSE "Lost"
    /\ UNCHANGED <<image, peer, debits>>

\* Exact authenticated history is positive evidence even without a reply.
\* Missing data or a different receipt never clears the reservation.
Reconcile ==
    /\ phase = "Waiting" /\ task.uncertain
    /\ \E offered \in {peer, P!Decision(Other,"Applied")}, source \in {"ledger","other"} :
        LET match == P!Resolve(P!Open,Request,source,offered) # P!Open
        IN /\ task' = IF match THEN T!Resolve(task) ELSE task
           /\ phase' = IF match THEN "Verified" ELSE phase
           /\ event' = IF match THEN "Reconciled" ELSE "NoMatch"
    /\ UNCHANGED <<image, peer, debits>>

Next ==
    \/ phase = "Idle" /\ Write(Hold, "Ready", "HoldBlocked")
    \/ phase = "Waiting" /\ Write(Hold, "Ready", "HoldBlocked")
    \/ phase = "Verified" /\ Write(Close, "Done", "CloseBlocked")
    \/ phase = "Verified" /\ Write([Close EXCEPT !.tag = 41], "Done", "CloseBlocked")
    \/ phase = "Done" /\ Write(Close, "Done", "Done")
    \/ \E n \in {1,3} : Write(Note(n), phase, phase)
    \/ Resume \/ Send \/ Timeout \/ Deliver \/ Reply \/ Reconcile
    \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

Count(action) == Cardinality({i \in DOMAIN image.history : image.history[i] = action})
RecordedSafe ==
    /\ R!Replays(Initial, Owners, Reduce, image)
    /\ image.memory.neighbor = Initial.neighbor
    /\ Fits(image.history, IF Status = "Held" THEN 1 ELSE 0)
    /\ LET f == image.memory.funds
       IN /\ f.free + f.held + f.paid = Gross
          /\ f.held + f.paid = Gross * Count(Hold)
          /\ f.paid = Gross * Count(Close)
    /\ Count(Close) <= debits /\ debits <= Count(Hold) /\ Count(Hold) <= 1
    /\ (debits = 1 <=> peer = P!Decision(Request, "Applied"))
    /\ (Status = "Open" <=> phase = "Idle")
    /\ (Status = "Paid" <=> phase \in {"CloseBlocked","Done"})
    /\ (phase \in {"Verified", "CloseBlocked", "Done"} => debits = 1)
    /\ (phase = "Waiting" => Status = "Held" /\ ~T!CanRetry(task))

NeverRecorded == ~(phase = "Done" /\ Count(Close) = 1)
NeverBusy == ~(phase = "Idle" /\ event = "busy" /\ ~Admission(Hold))
NeverReserved == ~(phase = "Waiting" /\ event = "busy" /\ Len(image.history) = 2)
NeverRollback == ~(phase = "Verified" /\ event = "Trap" /\ Count(Close) = 0 /\ debits = 1)
NeverWrong == ~(phase = "Verified" /\ event = "refusal")
NeverBlocked == ~(phase = "CloseBlocked" /\ event = "BadResult")
NeverResumed == ~(phase = "Done" /\ event = "Resumed")
NeverLate == ~(event = "Late" /\ debits = 1)
NeverDuplicate == ~(event = "Duplicate" /\ debits = 1)
NeverRecovery == ~(phase = "Done" /\ task.resolved /\ ~task.awaiting)
NeverMismatch == ~(event = "NoMatch" /\ Status = "Held")
NeverRepeated == ~(phase = "Done" /\ event = "refusal")
NeverPending == ~(phase = "Waiting" /\ event = "refusal" /\ task.uncertain)
=============================================================================
