------------------------------ MODULE Cancel ------------------------------
EXTENDS Naturals, Sequences, FiniteSets
IC == INSTANCE ICRules
I == INSTANCE ICIngress
R == INSTANCE Rechain
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* One origin. Alice's funding request deliberately collides numerically
\* with a cancellation. A second order and two other scopes are independent.
Item(kind,key,g) == [site |-> 1, user |-> "alice", kind |-> kind, key |-> key, gen |-> g]
Mark(g) == Item("cancel",31,g)
Funding == Item("fund",31,1)
NewSpend == Item("fund",80,2)
Other == Item("cancel",32,1)
Foreign == {[Mark(1) EXCEPT !.user = "bob"], [Mark(1) EXCEPT !.site = 2]}
Local(m) == m.site = 1 /\ m.user = "alice"
Matches(m,n) ==
    /\ m.site = n.site \/ Fault = "site"
    /\ m.user = n.user \/ Fault = "user"
    /\ m.kind = n.kind \/ Fault = "kind"
    /\ m.key = n.key \/ Fault = "key"
    /\ m.gen = n.gen \/ Fault = "generation"
Drop(store,m) == {n \in store : ~Matches(m,n)}
Active == s.gen > 0 /\ ~s.ack
Expected == Foreign \cup (CASE s.fund = "pending" -> {Funding} [] s.fund = "new" -> {NewSpend}
                             [] OTHER -> {})
            \cup (IF s.other THEN {Other} ELSE {}) \cup (IF Active THEN {Mark(s.gen)} ELSE {})

\* Continuous book. One of two SOL filled at 100. The remaining bid is
\* fully reserved at 101. Quote quantities are six-decimal atoms.
Partial == [key |-> 31, state |-> "open", filled |-> 1, cancelled |-> 0, fee |-> 100000]
Closed == [Partial EXCEPT !.state = "cancelled", !.cancelled = 1]
Filled == [Partial EXCEPT !.state = "filled", !.filled = 2, !.fee = 150500]
Decoy == [key |-> 32, state |-> "cancelled", filled |-> 0, cancelled |-> 1, fee |-> 0]
Missing == [Partial EXCEPT !.state = "missing"]
Wallet == [free |-> 48799000, held |-> 101101000, sol |-> 1]
Initial == [orders |-> <<Partial,Decoy>>, wallet |-> Wallet]
Owners == <<"orders","wallet">>
Row == s.chain.memory.orders[1]
Reduce(owner,d,a) ==
    IF owner = "orders"
    THEN IF d[1].key # a.key \/ d[1].state # "open" THEN R!Refuse("already closed")
         ELSE R!Accept([d EXCEPT ![1] = IF a.op = "fill" THEN Filled ELSE Closed])
    ELSE LET sold == a.op = "fill"
             cost == IF sold THEN (IF Fault = "fee" THEN 101000000 ELSE 101050500) ELSE 0
             release == IF ~sold /\ Fault = "refund" THEN 2 * d.held ELSE d.held
         IN R!Accept([free |-> d.free + release - cost, held |-> 0, sol |-> IF sold THEN 2 ELSE 1])
Dispatch(op) ==
    LET r == R!Dispatch(s.chain,Owners,[op |-> op,key |-> 31],Reduce,TRUE,FALSE)
    IN IC!Commit(s.chain,r.state,r.kind = "commit",TRUE)

Init ==
    s = [store |-> Foreign \cup {Funding,Other}, fund |-> "pending", other |-> TRUE,
         gen |-> 0, ack |-> FALSE, reviewed |-> FALSE, view |-> "review",
         chain |-> R!Start(Initial), calls |-> <<I!Entry(10),I!Entry(10)>>, sends |-> 0, replies |-> {},
         captured |-> <<>>, event |-> "start", valid |-> TRUE]

\* Each compare-and-write is a serialized mutation under the account's
\* lock. A fresh explicit review may supersede only the same cancellation.
Claim ==
    /\ s.gen = 0 \/ (s.gen = 1 /\ Active)
    /\ \E confirm, writable \in BOOLEAN :
       LET allowed == s.gen = 0 \/ s.reviewed
           allow == (confirm \/ Fault = "auto") /\ (writable \/ Fault = "storage")
                    /\ (allowed \/ Fault = "unchecked")
                    /\ (s.fund # "pending" \/ Fault # "block")
           keep == IF s.gen = 0 THEN s.store ELSE Drop(s.store,Mark(s.gen))
           next == IF Fault = "overwrite" THEN {Mark(s.gen+1)} ELSE keep \cup {Mark(s.gen+1)}
       IN s' = [s EXCEPT !.valid = (allow = (confirm /\ writable /\ allowed)),
                !.store = IF allow /\ writable THEN next ELSE @,
                !.gen = IF allow THEN @ + 1 ELSE @,
                !.view = IF allow THEN "unconfirmed" ELSE @,
                !.reviewed = IF allow THEN FALSE ELSE @,
                !.event = CASE allow -> "saved" [] ~allowed -> "reviewBlocked"
                            [] confirm -> "failed" [] OTHER -> "back"]
FundingAck ==
    /\ s.fund = "pending"
    /\ s' = [s EXCEPT !.fund = "none", !.store = Drop(@,Funding), !.event = "fundAck"]
OtherAck ==
    /\ s.other /\ s.chain.memory.orders[2] = Decoy
    /\ s' = [s EXCEPT !.other = FALSE, !.store = Drop(@,Other), !.event = "otherAck"]
Spend ==
    /\ s.gen > 0 /\ s.fund # "new"
    /\ LET blocked == \E m \in s.store :
                Local(m) /\ ~(Fault = "passCancel" /\ m.kind = "cancel")
                         /\ ~(Fault = "passFund" /\ m.kind = "fund")
       IN s' = [s EXCEPT !.valid = (blocked = (Active \/ s.other \/ s.fund = "pending")),
               !.fund = IF blocked THEN @ ELSE "new", !.store = IF blocked THEN @ ELSE @ \cup {NewSpend},
               !.event = IF blocked THEN "blocked" ELSE "next"]

\* A tab can disappear after saving. Only the original confirmation can
\* dispatch its generation. A fill can win before either cancel executes.
Send ==
    /\ Active /\ s.calls[s.gen].status = "absent" /\ Mark(s.gen) \in s.store
    /\ s' = [s EXCEPT !.calls[s.gen] = I!Receive(@,0),
             !.sends = @ + 1, !.event = "sent"]
Fill ==
    /\ s.gen > 0 /\ Row.state = "open"
    /\ s' = [s EXCEPT !.chain = Dispatch("fill"), !.event = "fill"]
Execute ==
    /\ \E i \in DOMAIN s.calls, lost \in BOOLEAN :
       /\ s.calls[i].status = "received"
       /\ LET next == Dispatch("cancel")
              response == I!Respond(I!Start(s.calls[i],0),1,"replied",next.memory.orders[1])
          IN s' = [s EXCEPT !.calls[i] = IF lost THEN I!Forget(response) ELSE response,
                   !.chain = next, !.event = IF lost THEN "lost" ELSE "committed",
                   !.view = IF lost /\ Fault = "warning" THEN "refused" ELSE @]

\* A completion must match the captured generation, not merely the order
\* key. A live or missing result supplies no permission to clear or resend.
Observe(m,r,via) ==
    LET done == r.state \in {"filled","cancelled"}
        bound == r.key = m.key \/ Fault = "position"
        remove == bound /\ (done \/ (r.state = "open" /\ Fault = "open")
                            \/ (r.state = "missing" /\ Fault = "missing"))
        same == Active /\ m = Mark(s.gen) /\ bound
        accepted == same /\ done /\ r.key = 31
        old == m.gen # s.gen
    IN s' = [s EXCEPT !.store = IF remove THEN Drop(@,m) ELSE @,
             !.ack = @ \/ accepted,
             !.view = IF same /\ done THEN r.state
                      ELSE IF Fault = "regress" /\ ~done THEN "unconfirmed" ELSE @,
             !.reviewed = IF same THEN r.state = "open" ELSE @,
             !.sends = IF via = "status" /\ Fault = "resend" THEN @ + 1 ELSE @,
             !.replies = IF via = "reply" THEN @ \cup {m.gen} ELSE @,
             !.captured = IF via = "delay" THEN <<>> ELSE @,
             !.event = CASE ~bound -> "wrongRow"
                         [] r.state = "missing" -> "unavailable"
                         [] old /\ done /\ via = "delay" -> "oldStatus"
                         [] old /\ done -> "oldReply"
                         [] ~done /\ s.ack -> "oldOpen"
                         [] ~done -> "open"
                         [] OTHER -> via]
Check ==
    /\ Active
    /\ \E r \in {Row,Missing,s.chain.memory.orders[2]} : Observe(Mark(s.gen),r,"status")
Reply ==
    /\ \E i \in DOMAIN s.calls :
       /\ I!HasResponse(s.calls[i]) /\ i \notin s.replies
       /\ Observe(Mark(i),s.calls[i].payload,"reply")
Capture ==
    /\ s.gen = 1 /\ Active /\ s.captured = <<>>
    /\ s' = [s EXCEPT !.captured = <<Mark(s.gen),Row>>, !.event = "capture"]
Delayed ==
    /\ s.captured # <<>>
    /\ Observe(s.captured[1],s.captured[2],"delay")
Next == Claim \/ FundingAck \/ OtherAck \/ Spend \/ Send \/ Fill \/ Execute
        \/ Check \/ Reply \/ Capture \/ Delayed \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

CancelSafety ==
    /\ s.valid /\ s.store = Expected
    /\ s.gen \in 0..2 /\ s.sends <= s.gen
    /\ s.sends = Cardinality({i \in 1..2 : s.calls[i].status # "absent"})
    /\ (s.fund = "new" => s.ack /\ ~s.other)
    /\ (Active => s.view = "unconfirmed" /\ Mark(s.gen) \in s.store)
    /\ (s.ack => s.view = Row.state /\ Row.state \in {"cancelled","filled"})
    /\ (s.reviewed => Active)
    /\ s.chain.memory.orders[2] = Decoy
    /\ Row \in {Partial,Closed,Filled}
    /\ Len(s.chain.history) = (IF Row = Partial THEN 0 ELSE 1)
    /\ s.chain.memory.wallet = CASE Row = Partial -> Wallet
                                 [] Row = Filled -> [free |-> 48849500, held |-> 0, sol |-> 2]
                                 [] OTHER -> [free |-> 149900000, held |-> 0, sol |-> 1]
    /\ R!Replays(Initial,Owners,Reduce,s.chain)

NeverBack == ~(s.gen = 0 /\ s.event = "back" /\ s.sends = 0)
NeverFailure == ~(s.gen = 0 /\ s.event = "failed" /\ s.sends = 0)
NeverCoexist == ~(s.event = "sent" /\ s.store = Foreign \cup {Funding,Mark(1),Other})
NeverFundAck == ~(s.event = "fundAck" /\ s.store = Foreign \cup {Mark(1),Other})
NeverOtherAck == ~(s.event = "otherAck" /\ s.store = Foreign \cup {Mark(1),Funding})
NeverSaved == ~(s.event = "open" /\ s.gen = 1 /\ s.sends = 0 /\ s.view = "unconfirmed")
NeverWarning == ~(s.event = "lost" /\ s.gen = 1 /\ Row = Closed /\ s.view = "unconfirmed")
NeverMissing == ~(s.event = "unavailable" /\ s.calls[1].status = "done" /\ Active)
NeverDecoy == ~(s.event = "wrongRow" /\ Active /\ Row = Partial /\ s.sends = 1)
NeverCancelled == ~(s.event = "status" /\ s.calls[1].status = "done" /\ s.view = "cancelled"
                    /\ s.sends = 1 /\ s.store = Foreign \cup {Funding,Other} /\ Row = Closed)
NeverFilled == ~(s.event = "status" /\ s.calls[1].status = "done" /\ s.view = "filled"
                 /\ s.sends = 1 /\ s.store = Foreign \cup {Funding,Other} /\ Row = Filled)
NeverOnlyFund == ~(s.event = "blocked" /\ s.store = Foreign \cup {Funding})
NeverOnlyCancel == ~(s.event = "blocked" /\ s.store = Foreign \cup {Mark(1)})
NeverNext == ~(s.event = "next" /\ s.ack /\ s.store = Foreign \cup {NewSpend})
NeverUnchecked == ~(s.event = "reviewBlocked" /\ s.gen = 1 /\ s.sends = 1)
NeverReview == ~(s.event = "saved" /\ s.gen = 2 /\ s.calls[1].status = "received"
                 /\ s.store = Foreign \cup {Funding,Mark(2),Other})
NeverOldReply == ~(s.event = "oldReply" /\ Mark(2) \in s.store /\ s.view = "unconfirmed")
NeverOldStatus == ~(s.event = "oldStatus" /\ Mark(2) \in s.store /\ s.view = "unconfirmed")
NeverOldOpen == ~(s.event = "oldOpen" /\ s.view = "cancelled" /\ s.calls[1].status = "done")
NeverOnce == ~(s.event = "status" /\ s.ack /\ s.sends = 2 /\ s.view = "cancelled"
               /\ s.calls[1].status = "done" /\ s.calls[2].status = "done" /\ Len(s.chain.history) = 1)
=============================================================================
