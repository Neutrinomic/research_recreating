------------------------------ MODULE Consent ------------------------------
EXTENDS Naturals, Sequences
I == INSTANCE ICIngress
R == INSTANCE Rechain

CONSTANT Fault
VARIABLES session, view, intent, sends, chain, reply, poll, left, note, lostCancel
vars == <<session, view, intent, sends, chain, reply, poll, left, note, lostCancel>>

\* One immutable proposal, via either a ticket or an assistant. Alice
\* signs out, Bob signs in, then Alice returns in a new session.
Principal(s) == IF s = 2 THEN "bob" ELSE "alice"
Card == [owner |-> "alice", venue |-> 1, generation |-> 7, key |-> 9,
         pair |-> "SOL", side |-> "buy", quantity |-> 2, limit |-> 101,
         maxDebit |-> 202202, revision |-> 1]
Variants == {Card, [Card EXCEPT !.owner = "bob"], [Card EXCEPT !.venue = 2],
             [Card EXCEPT !.generation = 8], [Card EXCEPT !.key = 10],
             [Card EXCEPT !.side = "sell"], [Card EXCEPT !.quantity = 3],
             [Card EXCEPT !.maxDebit = 203203], [Card EXCEPT !.revision = 2]}
Owners == <<"orders", "wallet">>
Empty == [orders |-> 0, wallet |-> [balance |-> 250000, held |-> 0]]
Rev == chain.memory.orders
Wallet == chain.memory.wallet
None == [session |-> 0, revision |-> 0]

Reduce(owner, old, a) ==
    IF owner = "orders"
    THEN IF a.op = "place" /\ old = 0 THEN R!Accept(1)
         ELSE IF a.op = "cancel" /\ old = 1 THEN R!Accept(2)
         ELSE R!Refuse("duplicate")
    ELSE R!Accept([old EXCEPT !.held = IF a.op = "place" THEN a.card.maxDebit ELSE 0])
Apply(op) == R!Dispatch(chain, Owners, [op |-> op, card |-> intent[1]], Reduce, TRUE, FALSE)
Ingress(d, lost) ==
    LET active == I!Start(I!Receive(I!Entry(10), 0), 0)
        ack == I!Respond(active, 0, "replied", d.state.memory.orders)
    IN IF lost THEN I!Forget(ack) ELSE ack

Init ==
    /\ session = 1 /\ view = "preview"
    /\ intent = <<>> /\ sends = 0 /\ chain = R!Start(Empty)
    /\ reply = "none" /\ poll = None /\ left = "none" /\ note = "idle" /\ lostCancel = FALSE

Decline ==
    /\ view = "preview" /\ view' = "declined"
    /\ UNCHANGED <<session, intent, sends, chain, reply, poll, left, note, lostCancel>>

\* Record the exact shown proposal before sending. A different request
\* needs a new review. A saved record alone is never permission to resend.
Confirm ==
    /\ view = "preview"
    /\ \E proposed \in Variants :
        LET valid == proposed = Card \/ Fault = "change"
        IN /\ intent' = IF valid THEN <<proposed>> ELSE <<>>
           /\ view' = IF valid THEN "checking" ELSE "changed"
    /\ UNCHANGED <<session, sends, chain, reply, poll, left, note, lostCancel>>
Send ==
    /\ session = 1 /\ view = "checking" /\ sends = 0
    /\ sends' = 1
    /\ UNCHANGED <<session, view, intent, chain, reply, poll, left, note, lostCancel>>
DoubleClick ==
    /\ sends = 1 /\ session = 1 /\ view = "checking"
    /\ sends' = IF Fault = "twice" THEN sends + 1 ELSE sends
    /\ note' = "double"
    /\ UNCHANGED <<session, view, intent, chain, reply, poll, left, lostCancel>>

\* A sent message can execute after the browser switched owners.
\* The authenticated sender and key travel in the saved envelope.
Commit ==
    /\ sends = 1 /\ Rev = 0
    /\ \E lost \in BOOLEAN :
        LET result == Apply("place")
            answer == Ingress(result, lost)
        IN /\ chain' = result.state
           /\ reply' = answer.status
           /\ view' = IF session # 1 THEN view
                      ELSE IF I!HasResponse(answer) THEN "staged"
                      ELSE IF Fault = "lost" THEN "refused" ELSE "checking"
    /\ note' = IF session = 2 THEN "committedAway" ELSE "posted"
    /\ UNCHANGED <<session, intent, sends, poll, left, lostCancel>>

Reload ==
    /\ session < 3 /\ session' = session + 1
    /\ left' = IF session = 1 THEN
                   CASE intent = <<>> -> "before"
                     [] sends = 0 -> "unsent"
                     [] Rev = 0 -> "inflight"
                     [] view = "checking" /\ reply = "done" -> "missed"
                     [] OTHER -> "known"
               ELSE left
    /\ view' = IF session' = 3 /\ intent # <<>> THEN "checking" ELSE "empty"
    /\ sends' = IF Fault = "auto" /\ session = 2 /\ intent # <<>> /\ sends = 0
                THEN 1 ELSE sends
    /\ UNCHANGED <<intent, chain, reply, poll, note, lostCancel>>

\* A status read may find no decision yet. One delayed read can overlap
\* a fresh lookup, cancellation, logout and return by the same principal.
Lookup(s) ==
    [session |-> s, revision |-> IF Principal(s) = Card.owner THEN Rev ELSE 0]
Display(r) ==
    IF r.session # session /\ Fault # "foreign" THEN view
    ELSE IF r.revision = 2 THEN "cancelled"
    ELSE IF r.revision = 1 /\ (view \notin {"cancelled", "cancelling"}
                               \/ Fault = "stale") THEN "staged"
    ELSE view
ReadNow ==
    /\ intent # <<>> /\ view' = Display(Lookup(session))
    /\ note' = "read"
    /\ UNCHANGED <<session, intent, sends, chain, reply, poll, left, lostCancel>>
BeginPoll ==
    /\ Principal(session) = "alice" /\ intent # <<>> /\ poll = None
    /\ poll' = Lookup(session)
    /\ UNCHANGED <<session, view, intent, sends, chain, reply, left, note, lostCancel>>
DeliverPoll ==
    /\ poll # None /\ poll' = None /\ view' = Display(poll)
    /\ note' = IF view' # view /\ (session # poll.session \/
                    (view \in {"cancelled", "cancelling"} /\ poll.revision < 2)) THEN "regression"
               ELSE IF session = 2 /\ poll.revision = 1 THEN "private"
               ELSE IF session = 3 /\ poll.session = 1 /\ poll.revision = 1 THEN "oldSession"
               ELSE IF view = "cancelled" /\ poll.revision = 1 THEN "oldStage"
               ELSE IF poll.revision = 0 /\ Rev > 0 THEN "emptyPoll"
               ELSE "delivered"
    /\ UNCHANGED <<session, intent, sends, chain, reply, left, lostCancel>>

\* The owner separately requests an eligible cancellation. An unknown
\* result stays visibly uncertain until a current receipt is recovered.
Cancel ==
    /\ Principal(session) = "alice" /\ view = "staged" /\ Rev = 1
    /\ \E lost \in BOOLEAN :
        LET result == Apply("cancel")
            answer == Ingress(result, lost)
        IN /\ chain' = result.state
           /\ view' = IF I!HasResponse(answer) THEN "cancelled" ELSE "cancelling"
           /\ note' = IF lost THEN "lostCancel" ELSE "closed"
           /\ lostCancel' = lost
    /\ UNCHANGED <<session, intent, sends, reply, poll, left>>

Next == Decline \/ Confirm \/ Send \/ DoubleClick \/ Commit \/ Reload
        \/ ReadNow \/ BeginPoll \/ DeliverPoll \/ Cancel \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Independent checks of actual records, reserved cash, dispatch count
\* and what the active session is allowed to see.
ConsentSafety ==
    /\ intent \in {<<>>, <<Card>>}
    /\ sends \in 0..Len(intent)
    /\ Rev = Len(chain.history) /\ Rev \in 0..2
    /\ (Rev > 0) = (reply \in {"done", "replied"})
    /\ (Rev > 0 => sends = 1 /\ chain.history[1] = [op |-> "place", card |-> Card])
    /\ (Rev = 2 => chain.history[2] = [op |-> "cancel", card |-> Card])
    /\ Wallet.balance = 250000 /\ Wallet.held = (IF Rev = 1 THEN 202202 ELSE 0)
    /\ R!Replays(Empty, Owners, Reduce, chain)
    /\ (session = 2 => view = "empty" /\ Lookup(session).revision = 0)
    /\ (session # 1 => view # "preview")
    /\ (intent = <<>> => view \in {"preview", "declined", "changed", "empty"})
    /\ (intent # <<>> /\ session # 2 =>
        CASE Rev = 0 -> view = "checking"
          [] Rev = 1 -> view \in {"checking", "staged"}
          [] Rev = 2 -> view \in {"checking", "cancelling", "cancelled"})
    /\ (left = "before" => intent = <<>>)
    /\ (left = "unsent" => sends = 0)
    /\ note # "regression"

NeverDeclined == view # "declined"
NeverChanged == view # "changed"
NeverPreConfirm == ~(session = 3 /\ left = "before" /\ sends = 0 /\ intent = <<>>)
NeverPreSend == ~(session = 3 /\ left = "unsent" /\ sends = 0 /\ view = "checking")
NeverOnce == ~(note = "double" /\ sends = 1 /\ Rev = 1 /\ reply = "done")
NeverRecover == ~(session = 3 /\ left = "missed" /\ view = "staged" /\ note = "read")
NeverAway == ~(session = 2 /\ note = "committedAway" /\ Wallet.held = 202202)
NeverPrivate == ~(session = 2 /\ note = "private" /\ view = "empty")
NeverOldSession == ~(session = 3 /\ note = "oldSession" /\ view = "checking")
NeverLostCancel == ~(note = "lostCancel" /\ view = "cancelling" /\ Rev = 2)
NeverOldStage == ~(view = "cancelled" /\ note = "oldStage" /\ session = 1 /\ lostCancel)
NeverEmptyPoll == ~(view = "staged" /\ note = "emptyPoll")
=============================================================================
