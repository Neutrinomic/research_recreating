------------------------------ MODULE Late ------------------------------
EXTENDS Naturals, Sequences
IC == INSTANCE ICRules
I == INSTANCE ICIngress
R == INSTANCE Rechain
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* One confirmed, non-crossing SOL bid. All quote values use six decimals.
Card == [venue |-> 1, user |-> "alice", market |-> "SOL", key |-> 7,
         quantity |-> 2, limit |-> 10, hold |-> 20020000]
Initial == [receipt |-> 0, wallet |-> [free |-> 25000000, held |-> 0]]
Owners == <<"receipt","wallet">>
Rev == s.chain.memory.receipt
Alice == s.epoch # 2
Event(op) == [op |-> op, card |-> Card]
Reduce(owner,d,a) ==
    IF owner = "receipt"
    THEN IF (d = 0 /\ a.op = "place") \/ (d = 1 /\ a.op = "cancel")
         THEN R!Accept(d+1) ELSE R!Refuse("wrong revision")
    ELSE IF a.op = "place"
         THEN R!Accept([free |-> d.free - a.card.hold, held |-> a.card.hold])
         ELSE R!Accept([free |-> d.free + (IF Fault = "double" THEN 2*d.held ELSE d.held),
                        held |-> IF Fault = "locked" THEN d.held ELSE 0])
Apply(op) ==
    LET event == [op |-> op, card |-> s.saved[1]]
        r == R!Dispatch(s.chain,Owners,event,Reduce,TRUE,FALSE)
    IN IC!Commit(s.chain,r.state,r.kind = "commit",TRUE)
Lost(call,rev) == I!Forget(I!Respond(I!Start(call,1),2,"replied",rev))
NoPoll == [epoch |-> 0, rev |-> 0]
Snapshot == [epoch |-> s.epoch, rev |-> Rev]

Init ==
    s = [epoch |-> 1, saved |-> <<>>, pending |-> "none", view |-> "blank",
         source |-> 0, high |-> 0, sent |-> 0, placeAt |-> 0, emptyAt |-> 0,
         cancelAt |-> 0, closedAt |-> 0, poll |-> NoPoll, delivered |-> FALSE,
         place |-> I!Entry(10), cancel |-> I!Entry(10), chain |-> R!Start(Initial),
         awaitingAtSwitch |-> FALSE, event |-> "start"]

\* A missing lookup is observable before the accepted ingress runs.
\* No second economic intent can be inferred from that observation.
Submit ==
    /\ Alice /\ s.placeAt = 0
    /\ s' = [s EXCEPT !.saved = <<Card>>, !.pending = "place", !.view = "checking",
             !.placeAt = s.epoch, !.sent = 1, !.place = I!Receive(@,0), !.event = "submit"]
EmptyLookup ==
    /\ Alice /\ s.place.status = "received" /\ s.emptyAt = 0 /\ Rev = 0
    /\ s' = [s EXCEPT !.emptyAt = s.epoch, !.event = "empty",
             !.saved = IF Fault = "key" THEN <<>> ELSE @,
             !.view = IF Fault = "absence" THEN "refused" ELSE @,
             !.sent = IF Fault = "resubmit" THEN @ + 1 ELSE @]
Place ==
    /\ s.emptyAt # 0 /\ s.place.status = "received"
    /\ s' = [s EXCEPT !.chain = Apply("place"), !.place = Lost(@,1), !.event = "placed"]
RequestCancel ==
    /\ Alice /\ s.view = "open" /\ s.cancelAt = 0
    /\ s' = [s EXCEPT !.cancelAt = s.epoch, !.cancel = I!Receive(@,0), !.sent = @ + 1,
             !.pending = "cancel", !.view = "unconfirmed", !.event = "cancel"]
Cancel ==
    /\ s.cancel.status = "received"
    /\ s' = [s EXCEPT !.chain = Apply("cancel"), !.cancel = Lost(@,2), !.event = "lost",
             !.pending = IF Fault = "lost" THEN "none" ELSE @]

\* One earlier lookup can be delivered after a later authoritative read.
\* The session epoch and receipt revision are separate checks. In particular
\* a reauthenticated Alice can have high = 0 when an earlier 1 arrives.
Capture ==
    /\ Alice /\ s.emptyAt # 0 /\ s.poll = NoPoll /\ s.cancelAt = 0
    /\ Rev = 0 \/ (Rev = 1 /\ s.view = "open")
    /\ s' = [s EXCEPT !.poll = Snapshot, !.event = "captured"]
Observe(r,late) ==
    LET scoped == r.epoch = s.epoch \/ (Fault = "foreign" /\ ~Alice)
                  \/ (Fault = "aba" /\ s.epoch = 3)
        readable == scoped /\ (r.rev >= s.high \/ Fault = "revision")
        show == readable /\ r.rev > 0
        waiting == s.pending = "cancel" /\ r.rev = 1 /\ Fault # "warning"
        status == CASE r.rev = 2 -> "cancelled" [] waiting -> "unconfirmed" [] OTHER -> "open"
    IN s' = [s EXCEPT !.delivered = @ \/ late, !.event = IF late THEN "delayed" ELSE "fresh",
             !.view = IF show THEN status ELSE IF Fault = "oldEmpty" /\ r.rev = 0 /\ s.high > 0
                       THEN "blank" ELSE @,
             !.source = IF show THEN r.epoch ELSE @,
             !.high = IF show THEN r.rev ELSE @,
             !.pending = IF show /\ ~waiting THEN "none" ELSE @,
             !.closedAt = IF show /\ r.rev = 2 THEN s.epoch ELSE @,
             !.sent = IF Fault = "recancel" /\ s.pending = "cancel" THEN @ + 1 ELSE @]
Read ==
    /\ Alice /\ Rev > 0 /\ Observe(Snapshot,FALSE)
Deliver ==
    /\ s.poll # NoPoll /\ ~s.delivered /\ Observe(s.poll,TRUE)

\* The wrapper drops the current actor and private display cache on sign-out.
\* The admitted update and durable owner record outlive the session.
Switch ==
    /\ s.epoch = 1
    /\ s' = [s EXCEPT !.epoch = 2, !.source = 0, !.high = 0, !.event = "bob",
             !.awaitingAtSwitch = (s.cancel.status = "done" /\ s.closedAt = 0),
             !.view = IF Fault = "clear" THEN @ ELSE "blank"]
Return ==
    /\ s.epoch = 2
    /\ s' = [s EXCEPT !.epoch = 3, !.event = "return",
             !.view = CASE s.pending = "place" -> "checking"
                        [] s.pending = "cancel" -> "unconfirmed" [] OTHER -> "blank",
             !.sent = IF Fault = "auto" /\ s.pending # "none" THEN @ + 1 ELSE @]
Next == Submit \/ EmptyLookup \/ Place \/ RequestCancel \/ Cancel \/ Capture
        \/ Read \/ Deliver \/ Switch \/ Return \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

LateSafety ==
    /\ s.saved = (IF s.placeAt = 0 THEN <<>> ELSE <<Card>>)
    /\ s.sent = (IF s.cancelAt # 0 THEN 2 ELSE IF s.placeAt # 0 THEN 1 ELSE 0)
    /\ (s.pending = "cancel") = (s.cancelAt # 0 /\ s.closedAt = 0)
    /\ (s.emptyAt # 0 /\ Rev = 0 => s.pending = "place")
    /\ (~Alice => s.view = "blank" /\ s.source = 0 /\ s.high = 0)
    /\ (s.source = 0 \/ s.source = s.epoch)
    /\ (Alice /\ s.pending = "place" => s.view = "checking")
    /\ (Alice /\ s.pending = "cancel" => s.view = "unconfirmed")
    /\ (s.view = "open" => s.high = 1 /\ Rev = 1 /\ s.cancelAt = 0)
    /\ (s.high = 1 /\ s.cancelAt = 0 => s.view = "open")
    /\ (s.view = "cancelled" => s.high = 2 /\ Rev = 2)
    /\ (s.closedAt # 0 => Rev = 2 /\ s.view \in {"blank","cancelled"})
    /\ (s.closedAt = s.epoch => s.view = "cancelled")
    /\ (s.place.status = "done") = (Rev > 0)
    /\ (s.cancel.status = "done") = (Rev = 2)
    /\ s.chain.history = CASE Rev = 0 -> <<>> [] Rev = 1 -> <<Event("place")>>
                           [] OTHER -> <<Event("place"),Event("cancel")>>
    /\ s.chain.memory.wallet = (IF Rev = 1 THEN [free |-> 4980000, held |-> 20020000]
                                 ELSE Initial.wallet)
    /\ R!Replays(Initial,Owners,Reduce,s.chain)

\* The final witnesses include the entire ordered R-08 prefix. The poll
\* was captured before RequestCancel and delivered after the closing read.
Recovered == s.event = "delayed" /\ s.poll.rev = 1 /\ s.view = "cancelled"
             /\ s.closedAt = s.epoch /\ Rev = 2 /\ s.sent = 2 /\ s.saved = <<Card>>
NeverEmpty == ~(s.event = "empty" /\ s.pending = "place" /\ s.sent = 1 /\ Rev = 0)
NeverAway == ~(s.epoch = 2 /\ s.event = "placed" /\ s.emptyAt = 1 /\ s.view = "blank")
NeverOldEmpty == ~(s.event = "delayed" /\ s.poll.rev = 0 /\ s.view = "open" /\ s.high = 1)
NeverLost == ~(s.event = "lost" /\ s.view = "unconfirmed" /\ s.cancel.status = "done")
NeverWarning == ~(s.event = "delayed" /\ s.poll.rev = 1 /\ s.view = "unconfirmed" /\ Rev = 2)
NeverPrivate == ~(s.event = "delayed" /\ s.poll.rev = 1 /\ s.epoch = 2 /\ s.view = "blank")
NeverOldLogin == ~(s.event = "delayed" /\ s.poll.epoch = 1 /\ s.poll.rev = 1
                   /\ s.epoch = 3 /\ s.high = 0 /\ s.view = "blank")
NeverRestored == ~(s.event = "return" /\ s.cancel.status = "done" /\ s.view = "unconfirmed")
NeverSame == ~(Recovered /\ s.epoch = 1)
NeverAcross == ~(Recovered /\ s.poll.epoch = 1 /\ s.awaitingAtSwitch /\ s.epoch = 3)
NeverAgain == ~(Recovered /\ s.placeAt = 3)
=============================================================================
