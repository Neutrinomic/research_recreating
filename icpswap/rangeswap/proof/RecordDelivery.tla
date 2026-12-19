-------------------------- MODULE RecordDelivery --------------------------
EXTENDS Naturals, Sequences
IC == INSTANCE ICRules
L == INSTANCE ICRCLedger
R == INSTANCE Rechain
T == INSTANCE TaktRemote
F == INSTANCE ReactorFrame
C == INSTANCE ICCall
CONSTANT AckIsReceipt
VARIABLES ledger, chain, state, task, call, tx, rx, index, retried
vars == <<ledger, chain, state, task, call, tx, rx, index, retried>>

\* J17/J20. A single ICRC-1 transfer belongs to the pool. The downstream
\* RSX consumer gets a redacted notification only after the pool records it.
Pool == L!Account("Pool", L!None)
Wallet == L!Account("Ada", L!None)
Funds == [k \in {L!Key(Pool), L!Key(Wallet)} |-> IF k = L!Key(Pool) THEN 4 ELSE 0]
Pay == L!Transfer(L!None, Wallet, 3, 1, 17, 0)
Initial == [reserve |-> 4, completed |-> FALSE]
Owners == <<"reserve", "completed">>
Action == [id |-> 17, gross |-> 4, height |-> 0]
Reduce(name, old, a) ==
    IF name = "reserve" THEN
        IF old < a.gross THEN R!Refuse("Released") ELSE R!Accept(old - a.gross)
    ELSE IF old THEN R!Refuse("Repeated") ELSE R!Accept(TRUE)

Init ==
    /\ ledger = L!Start(Funds) /\ chain = R!Start(Initial)
    /\ state = "Waiting" /\ retried = FALSE
    /\ task = T!Calling /\ call = C!Initial
    /\ tx = F!Sender /\ rx = F!Receiver /\ index = 0

\* Reconciliation after a missed callback can reach the same Record
\* transition. Repeating the local write never repeats the ledger call.
LedgerTurn ==
    /\ state = "Waiting"
    /\ LET applied == L!Apply(ledger, L!Policy(1, 1, 0, TRUE), 0, "Pool", Pay)
       IN /\ applied.status = "Ok"
          /\ ledger' = applied.state
    /\ state' = "Receipt"
    /\ UNCHANGED <<chain, task, call, tx, rx, index, retried>>
Record ==
    /\ state = "Receipt"
    /\ \E fits, trap \in BOOLEAN :
        LET result == R!Dispatch(chain, Owners, Action, Reduce, fits, trap)
        IN /\ chain' = result.state
           /\ state' = IF result.kind = "commit" THEN "Publish" ELSE state
           /\ retried' = (retried \/ result.kind # "commit")
    /\ UNCHANGED <<ledger, task, call, tx, rx, index>>

\* The preallocated task/frame above become active at Publish. The
\* transport can retry an immutable sequence without reissuing a payment.
Send ==
    /\ state = "Publish" /\ tx.pending /\ C!Ready(call)
    /\ call' = C!Perform(call, TRUE) /\ tx' = F!Reserve(tx)
    /\ UNCHANGED <<ledger, chain, state, task, rx, index, retried>>
Receive ==
    /\ call.phase = "sent"
    /\ call' = C!Received(call) /\ rx' = F!Receive(rx, FALSE, FALSE)
    /\ UNCHANGED <<ledger, chain, state, task, tx, index, retried>>
LostAck ==
    /\ call.phase = "received"
    /\ call' = C!Unknown(call, FALSE) /\ tx' = F!Release(tx)
    /\ UNCHANGED <<ledger, chain, state, task, rx, index, retried>>
Ack ==
    /\ call.phase = "received"
    /\ call' = C!Returned(call) /\ tx' = F!Ack(tx)
    /\ task' = IF AckIsReceipt THEN T!Resolve(task) ELSE task
    /\ UNCHANGED <<ledger, chain, state, rx, index, retried>>
IndexTurn ==
    /\ rx.queued
    /\ \E ok \in BOOLEAN :
        /\ index' = IC!Commit(index, index + 1, ok, TRUE)
        /\ rx' = IC!Commit(rx, F!Dispatch(rx), ok, TRUE)
    /\ UNCHANGED <<ledger, chain, state, task, call, tx, retried>>
Deadline ==
    /\ state = "Publish" /\ task.phase = "calling"
    /\ task' = T!Deadline(task)
    /\ UNCHANGED <<ledger, chain, state, call, tx, rx, index, retried>>
Result ==
    /\ index = 1 /\ task.awaiting
    /\ \E decoded \in BOOLEAN : task' = T!Reply(task, decoded, FALSE)
    /\ UNCHANGED <<ledger, chain, state, call, tx, rx, index, retried>>
Resolve ==
    /\ task.uncertain /\ ~task.awaiting /\ index = 1
    /\ task' = T!Resolve(task)
    /\ UNCHANGED <<ledger, chain, state, call, tx, rx, index, retried>>
Next == LedgerTurn \/ Record \/ Send \/ Receive \/ LostAck \/ Ack \/ IndexTurn
        \/ Deadline \/ Result \/ Resolve \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* A lost ACK can disable Ack temporarily at every attempt. Weak fairness
\* of Ack alone need not help. Eventual local success and an index result
\* are explicit assumptions, including reconciliation of an unclear reply.
LocalProgress ==
    /\ WF_vars(LedgerTurn) /\ WF_vars(Record) /\ WF_vars(Send)
    /\ WF_vars(Receive) /\ WF_vars(IndexTurn) /\ WF_vars(Result) /\ WF_vars(Resolve)
FairIndex == Spec /\ LocalProgress /\ SF_vars(Ack)
WeakAck == Spec /\ LocalProgress /\ WF_vars(Ack)
IndexCompletion == <>(~tx.pending /\ index = 1 /\ task.phase = "done")

SafeRecord ==
    /\ R!Replays(Initial, Owners, Reduce, chain)
    /\ Len(chain.history) = (IF state = "Publish" THEN 1 ELSE 0)
    /\ Len(chain.history) <= Len(ledger.history) /\ Len(ledger.history) <= 1
    /\ ledger.balances[L!Key(Wallet)] = 3 * Len(ledger.history)
    /\ chain.memory.completed = (chain.memory.reserve = 0)
    /\ index <= Len(chain.history)
    /\ (task.phase = "done" => index = 1)
    /\ ~T!CanRetry(task)
NeverDelayedRecord == ~(retried /\ state = "Publish" /\ chain.memory.completed)
NeverAckBeforeIndex == ~(~tx.pending /\ index = 0 /\ task.phase = "calling")
NeverReconciled == ~(task.resolved /\ index = 1)
NeverTimeout == ~(task.uncertain /\ task.awaiting /\ rx.queued)
NeverDelivered == ~(task.phase = "done" /\ ~tx.pending /\ index = 1)
=============================================================================
