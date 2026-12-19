------------------------------ MODULE Funding ------------------------------
EXTENDS Integers, Sequences
L == INSTANCE ICRCLedger
H == INSTANCE ICRCHistory
IC == INSTANCE ICRules
Call == INSTANCE ICCall
Frame == INSTANCE ReactorFrame
Remote == INSTANCE TaktRemote
Chain == INSTANCE Rechain

CONSTANT FundingFault
VARIABLES route, now, ledger, log, attempts, answer, checked, evidence,
          call, tx, rx, task, exchange, replayed, rolledBack, raced
vars == <<route, now, ledger, log, attempts, answer, checked, evidence,
          call, tx, rx, task, exchange, replayed, rolledBack, raced>>

\* One already admitted player and one reserved claim for a single season.
Token == "simulated-ICPUSD"
Player == L!Account("player", L!None)
Bridge == L!Account("bridge", L!None)
Amount == 250
Policy == L!Policy(1, 1, 0, FALSE)
InitialFunds == IF route = "direct" THEN 251 ELSE 252
Balances == [k \in {L!Key(Player), L!Key(Bridge)} |->
                IF k = L!Key(Player) THEN InitialFunds ELSE 0]
Approval == [caller |-> Player.owner,
             arg |-> L!Approve(L!None, Bridge, 251, 0, 1, 1, 24, 0)]
Payment == IF route = "direct"
           THEN [caller |-> Player.owner,
                 arg |-> L!Transfer(L!None, Bridge, Amount, 1, 25, 0)]
           ELSE [caller |-> Bridge.owner,
                 arg |-> L!TransferFrom(L!None, Player, Bridge, Amount, 1, 25, 0)]

\* Abstract digest and external certificate verdict. Read from the pinned
\* tip back to genesis, across an optional archived prefix of 1 or 2 blocks.
Digest(block) == Append(block.phash, block.value)
Valid(block) == block.value \in {Approval, Payment}
ReadOne(reader) ==
    LET i == reader.left - 1
        src == H!Route(log, i)
    IN IF reader.phase # "reading" \/ src = "missing" THEN reader
       ELSE LET b == IF src = "archive" THEN log.archive[i+1]
                     ELSE log.local[i+1-Len(log.archive)]
            IN H!Present(reader, i, b, Digest, Valid)
CheckHistory(verdict) ==
    LET reader == H!Reader(H!Tip(H!Start, Digest))
        cert == [ledger |-> IF verdict = "wrong" THEN "another-ledger" ELSE Token,
                 authentic |-> verdict # "untrusted" \/ FundingFault = "trust",
                 fresh |-> verdict # "stale",
                 last_block_index |-> H!Size(log)-1,
                 last_block_hash |-> H!Tip(log, Digest).hash]
        pinned == H!Pin(reader, Token, cert)
        batch == H!Finish(ReadOne(ReadOne(pinned))).batch
    IN IF Len(batch) = 0 THEN L!None
       ELSE IF batch[Len(batch)].value = Payment THEN Len(batch)-1 ELSE L!None

\* The action binds the exact receipt to its intended beneficiary.
Owners == <<"wallet", "receipt", "held">>
Empty == [wallet |-> 0, held |-> Amount, receipt |-> <<>>]
Credit == [asset |-> Token, index |-> checked, request |-> Payment,
           player |-> IF FundingFault = "payee" THEN Bridge ELSE Player,
           amount |-> Amount, season |-> 1]
Reduce(owner, old, a) ==
    CASE owner = "wallet" -> Chain!Accept(old + a.amount)
      [] owner = "held" -> IF old >= a.amount THEN Chain!Accept(old - a.amount)
                            ELSE Chain!Refuse("No reservation")
      [] owner = "receipt" -> IF Len(old) = 0 \/ FundingFault = "duplicate"
                               THEN Chain!Accept(Append(old, a))
                               ELSE Chain!Refuse("Already credited")

Init ==
    /\ route \in {"direct", "pull"} /\ now = 0
    /\ ledger = L!Start(Balances) /\ log = H!Start
    /\ attempts = 0 /\ answer = "waiting" /\ checked = L!None /\ evidence = "unseen"
    /\ call = Call!Initial /\ tx = Frame!Sender /\ rx = Frame!Receiver
    /\ task = Remote!Calling /\ exchange = Chain!Start(Empty)
    /\ replayed = FALSE /\ rolledBack = FALSE /\ raced = FALSE

\* Authenticated peer commits and local observations are separate. A
\* lost successful response may be retried once with identical arguments.
Ready == route = "direct" \/ Len(ledger.history) > 0
Approve ==
    /\ ~Ready
    /\ LET r == L!Apply(ledger, Policy, now, Approval.caller, Approval.arg)
       IN /\ r.status = "Ok" /\ ledger' = r.state /\ log' = H!Add(log, Approval, Digest)
    /\ UNCHANGED <<route, now, attempts, answer, checked, evidence, call, tx, rx, task, exchange, replayed, rolledBack, raced>>

CanPay == Ready /\ checked = L!None /\ (attempts = 0 \/ answer = "unknown")
Wait ==
    /\ CanPay /\ now < 2 /\ now' = now+1
    /\ UNCHANGED <<route, ledger, log, attempts, answer, checked, evidence, call, tx, rx, task, exchange, replayed, rolledBack, raced>>
Pay ==
    /\ CanPay
    /\ LET r == L!Apply(ledger, Policy, now, Payment.caller, Payment.arg)
       IN /\ ledger' = r.state
          /\ log' = IF r.status = "Ok" THEN H!Add(log, Payment, Digest) ELSE log
          /\ answer' \in IF r.status = "Ok" THEN {"Ok", "unknown"} ELSE {r.status}
    /\ attempts' = attempts + 1
    /\ UNCHANGED <<route, now, checked, evidence, call, tx, rx, task, exchange, replayed, rolledBack, raced>>

Archive ==
    /\ checked = L!None /\ Len(log.local) > 0
    /\ log' = H!Archive(log, 1)
    /\ UNCHANGED <<route, now, ledger, attempts, answer, checked, evidence, call, tx, rx, task, exchange, replayed, rolledBack, raced>>
Verify ==
    /\ checked = L!None /\ attempts > 0
    /\ \E verdict \in {"valid", "stale", "wrong", "untrusted"} :
        /\ checked' = CheckHistory(verdict)
        /\ evidence' = verdict
    /\ UNCHANGED <<route, now, ledger, log, attempts, answer, call, tx, rx, task, exchange, replayed, rolledBack, raced>>

\* Reactor transports the verified claim from bridge to exchange. At most
\* one physical call is live. Retransmission preserves frame identity.
Send ==
    /\ checked # L!None /\ tx.pending /\ Call!Ready(call)
    /\ call' = Call!Perform(call, TRUE) /\ tx' = Frame!Reserve(tx)
    /\ UNCHANGED <<route, now, ledger, log, attempts, answer, checked, evidence, rx, task, exchange, replayed, rolledBack, raced>>
Receive ==
    /\ call.phase = "sent"
    /\ call' = Call!Received(call) /\ rx' = Frame!Receive(rx, FALSE, FALSE)
    /\ UNCHANGED <<route, now, ledger, log, attempts, answer, checked, evidence, tx, task, exchange, replayed, rolledBack, raced>>
Lost ==
    /\ Call!Live(call)
    /\ call' = Call!Unknown(call, call.phase = "sent") /\ tx' = Frame!Release(tx)
    /\ UNCHANGED <<route, now, ledger, log, attempts, answer, checked, evidence, rx, task, exchange, replayed, rolledBack, raced>>
Late ==
    /\ call.late
    /\ call' = Call!LateArrival(call) /\ rx' = Frame!Receive(rx, TRUE, FALSE)
    /\ raced' = (raced \/ (call.phase = "sent" /\ ~rx.stored))
    /\ UNCHANGED <<route, now, ledger, log, attempts, answer, checked, evidence, tx, task, exchange, replayed, rolledBack>>
Ack ==
    /\ call.phase = "received"
    /\ call' = Call!Returned(call) /\ tx' = Frame!Ack(tx)
    /\ task' = IF FundingFault = "ack" THEN Remote!Reply(task, TRUE, FALSE) ELSE task
    /\ UNCHANGED <<route, now, ledger, log, attempts, answer, checked, evidence, rx, exchange, replayed, rolledBack, raced>>

\* An exchange turn commits frame consumption and all recorded owners
\* together. A trap leaves the inbox queued for a later attempt.
ApplyResult(trap) ==
    LET result == Chain!Dispatch(exchange, Owners, Credit, Reduce, TRUE,
                                  trap /\ FundingFault # "trap")
    IN [store |-> result.state,
        inbox |-> IC!Commit(rx, Frame!Dispatch(rx), result.kind = "commit", TRUE)]
Apply ==
    /\ rx.queued
    /\ \E trap \in BOOLEAN :
        LET result == ApplyResult(trap)
        IN /\ exchange' = result.store
           /\ rx' = result.inbox
           /\ rolledBack' = (rolledBack \/ trap)
    /\ UNCHANGED <<route, now, ledger, log, attempts, answer, checked, evidence, call, tx, task, replayed, raced>>
Replay ==
    /\ Len(exchange.history) = 1 /\ ~replayed
    /\ exchange' = Chain!Dispatch(exchange, Owners, Credit, Reduce, TRUE, FALSE).state
    /\ replayed' = TRUE
    /\ UNCHANGED <<route, now, ledger, log, attempts, answer, checked, evidence, call, tx, rx, task, rolledBack, raced>>

Deadline ==
    /\ checked # L!None /\ task.phase = "calling"
    /\ task' = Remote!Deadline(task)
    /\ UNCHANGED <<route, now, ledger, log, attempts, answer, checked, evidence, call, tx, rx, exchange, replayed, rolledBack, raced>>
Reply ==
    /\ task.awaiting /\ Len(exchange.history) = 1
    /\ \E decoded \in BOOLEAN : task' = Remote!Reply(task, decoded, FALSE)
    /\ UNCHANGED <<route, now, ledger, log, attempts, answer, checked, evidence, call, tx, rx, exchange, replayed, rolledBack, raced>>
Reconcile ==
    /\ task.phase = "blocked" /\ ~task.awaiting
    /\ exchange.memory.receipt = <<Credit>>
    /\ task' = Remote!Resolve(task)
    /\ UNCHANGED <<route, now, ledger, log, attempts, answer, checked, evidence, call, tx, rx, exchange, replayed, rolledBack, raced>>
Rest ==
    /\ (checked = L!None /\ ~CanPay /\ Ready /\ CheckHistory("valid") = L!None)
       \/ (task.phase = "done" /\ ~tx.pending /\ ~rx.queued)
    /\ UNCHANGED vars

Next == Approve \/ Wait \/ Pay \/ Archive \/ Verify \/ Send \/ Receive \/ Lost \/ Late
        \/ Ack \/ Apply \/ Replay \/ Deadline \/ Reply \/ Reconcile \/ Rest

\* Observe external token movement and recorded local credit independently.
Backing == ledger.balances[L!Key(Bridge)]
Posted == exchange.memory.wallet = Amount
\* Independent of the Credit constructor. Check what actually landed
\* against the intended beneficiary and the external, zero-based ledger ID.
CorrectReceipt ==
    /\ Len(exchange.memory.receipt) = 1
    /\ LET r == exchange.memory.receipt[1]
       IN /\ r.asset = "simulated-ICPUSD" /\ r.season = 1
          /\ r.player = Player /\ r.amount = 250 /\ r.request = Payment
          /\ evidence = "valid" /\ checked # L!None /\ r.index = checked
          /\ r.index + 1 \in DOMAIN ledger.history
          /\ ledger.history[r.index + 1] = r.request

\* Even a later reservation sufficient for the old request must not be
\* consumed by a duplicate. Probe the reducer without changing this trace.
RejectReusedReceipt ==
    LET funded == [exchange EXCEPT !.memory.held = 250]
        again == Chain!Dispatch(funded, Owners, Credit, Reduce, TRUE, FALSE)
    IN again.kind = "refusal" /\ again.reason = "Already credited" /\ again.state = funded

ExactFunding ==
    /\ rx.queued => ApplyResult(TRUE) = [store |-> exchange, inbox |-> rx]
    /\ Posted => CorrectReceipt /\ RejectReusedReceipt
    /\ checked # L!None => evidence = "valid"
    /\ attempts <= 2 /\ Backing \in {0, Amount}
    /\ ledger.balances[L!Key(Player)] + Backing + Len(ledger.history) = InitialFunds
    /\ L!Allowance(ledger, now, Player, Bridge).amount =
         (IF route = "pull" /\ Ready /\ now = 0 /\ Backing = 0 THEN 251 ELSE 0)
    /\ answer = "Duplicate" => attempts = 2 /\ Backing = Amount
    /\ answer = "InsufficientAllowance" => Backing = 0
    /\ H!Size(log) = Len(ledger.history)
    /\ \A i \in DOMAIN ledger.history : H!Blocks(log)[i].value = ledger.history[i]
    /\ checked # L!None => /\ checked+1 \in DOMAIN ledger.history
                             /\ ledger.history[checked+1] = Payment /\ Backing = Amount
    /\ exchange.memory.wallet \in {0, Amount}
    /\ exchange.memory.held + exchange.memory.wallet = Amount
    /\ exchange.history = exchange.memory.receipt
    /\ exchange.history = IF Posted THEN <<Credit>> ELSE <<>>
    /\ Posted => checked # L!None /\ rx.stored /\ ~rx.queued
    /\ task.phase = "done" => Posted
    /\ Chain!Replays(Empty, Owners, Reduce, exchange)

NeverDirect == ~(route = "direct" /\ task.phase = "done" /\ ~tx.pending /\ Posted)
NeverRecovered == ~(route = "pull" /\ answer = "Duplicate" /\ task.resolved
                     /\ replayed /\ rolledBack /\ Len(log.archive) = 2)
NeverUncertain == ~(task.uncertain /\ task.awaiting /\ ~tx.pending /\ rx.queued /\ ~Posted)
NeverRefused == ~(answer = "InsufficientAllowance" /\ ~Posted)
NeverExpiredRetry == ~(attempts = 2 /\ answer = "TooOld" /\ Posted /\ task.phase = "done")
NeverUntrusted == ~(evidence = "untrusted" /\ Backing = Amount /\ checked = L!None /\ ~Posted)
NeverStale == ~(evidence = "stale" /\ Backing = Amount /\ checked = L!None /\ ~Posted)
NeverWrongLedger == ~(evidence = "wrong" /\ Backing = Amount /\ checked = L!None /\ ~Posted)
NeverOverlap == ~(raced /\ Posted /\ rx.firstLate /\ ~tx.pending)
NeverLate == ~(rx.firstLate /\ Posted /\ ~tx.pending)
=============================================================================
