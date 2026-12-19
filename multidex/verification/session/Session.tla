------------------------------ MODULE Session ------------------------------
EXTENDS Naturals, Sequences
IC == INSTANCE ICRules
I == INSTANCE ICIngress
R == INSTANCE Rechain
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* One tab, two identities and one reviewed order. Alice returns in a
\* different login epoch even though she uses the same account and market.
Who(e) == CASE e \in {1,5} -> "alice" [] e = 3 -> "bob" [] OTHER -> "guest"
Blank == [owner |-> "guest", epoch |-> 0, serial |-> 0, total |-> 0,
          history |-> <<>>, message |-> ""]
Profile(e,n) ==
    [owner |-> Who(e), epoch |-> e, serial |-> n,
     total |-> IF Who(e) = "alice" THEN 250000 ELSE 7000,
     history |-> CASE e = 3 -> <<3>> [] e = 1 /\ n = 1 -> <<6>> [] OTHER -> <<6,7>>,
     message |-> CASE e = 3 -> "Bob's fills" [] e = 5 -> "Alice's new alert"
                   [] n = 1 -> "Alice's old alert" [] OTHER -> "Alice's updated fills"]
Depth(pair,visit,ask) == [market |-> pair, visit |-> visit, ask |-> ask]
Empty == [price |-> 0, size |-> 0, focus |-> "", caret |-> 0]
Typed == [price |-> 101, size |-> 2, focus |-> "price", caret |-> 2]
Order == [owner |-> "alice", venue |-> "venue-1", market |-> "SOL",
          key |-> 9, side |-> "buy", price |-> 101, size |-> 2, maxDebit |-> 202202]
Owners == <<"orders","wallet">>
Start == [orders |-> <<>>, wallet |-> [free |-> 250000, held |-> 0]]
Reduce(owner,old,a) ==
    IF owner = "orders"
    THEN IF old = <<>> THEN R!Accept(<<a>>) ELSE R!Refuse("duplicate key")
    ELSE R!Accept([free |-> old.free - a.maxDebit, held |-> old.held + a.maxDebit])
Posted == Len(s.chain.history) = 1
Owner == Who(s.epoch) = "alice"
Live == s.mode = "live"
Known == s.view = "posted"
Saved == s.saved # <<>>
Init ==
    s = [stage |-> "boot", epoch |-> 0, mode |-> "loading", warning |-> "loading",
         route |-> <<"SOL">>, visit |-> 0, depth |-> Depth("SOL",0,98), draft |-> Empty,
         profile |-> Blank, serial |-> 0, waiting |-> FALSE, review |-> <<>>,
         saved |-> <<>>, sends |-> 0, doubled |-> FALSE, left |-> "",
         view |-> "empty", source |-> 0, nextKey |-> 0, event |-> "",
         connection |-> "initial", chain |-> R!Start(Start),
         ingress |-> I!Entry(10), delivered |-> FALSE]

\* Boot includes the memory-only reload path. A sample or unavailable
\* venue can be inspected but cannot accept a sign-in or a live action.
Boot ==
    /\ s.stage = "boot"
    /\ \E mode \in {"live","demo","down"} :
       s' = [s EXCEPT !.mode = mode,
              !.warning = IF mode = "live" \/ (mode = "demo" /\ Fault = "banner") THEN "" ELSE mode,
              !.stage = IF mode # "live" THEN "blocked"
                         ELSE IF s.epoch = 0 THEN "link" ELSE "guest"]
TryOffline ==
    /\ s.stage = "blocked"
    /\ s' = [s EXCEPT !.stage = "retry", !.event = s.mode,
             !.epoch = IF Fault = "login" /\ s.mode = "demo" THEN 1 ELSE @,
             !.sends = IF Fault = "offline" THEN @ + 1 ELSE @]
RetryBoot ==
    /\ s.stage = "retry"
    /\ s' = [s EXCEPT !.mode = "live", !.warning = "",
             !.stage = IF s.epoch = 0 THEN "link" ELSE "guest"]
EditLink ==
    /\ s.stage = "link"
    /\ s' = [s EXCEPT !.stage = "editLink", !.draft = Typed]
Switch ==
    /\ s.stage = "editLink"
    /\ s' = [s EXCEPT !.stage = "other", !.route = Append(@,"BTC"), !.visit = 1,
             !.depth = Depth("BTC",1,500), !.draft = IF Fault = "reset" THEN @ ELSE Empty]
EditOther ==
    /\ s.stage = "other"
    /\ s' = [s EXCEPT !.stage = "editOther", !.draft = [Typed EXCEPT !.price = 499]]
Back ==
    /\ s.stage = "editOther"
    /\ s' = [s EXCEPT !.stage = "back", !.route = SubSeq(@,1,1), !.visit = 2,
             !.depth = Depth("SOL",2,102), !.draft = IF Fault = "back" THEN @ ELSE Empty]
OldDepth ==
    /\ s.stage = "back"
    /\ LET old == Depth("SOL",0,98)
       IN s' = [s EXCEPT !.stage = "account",
                !.depth = IF old.market = s.depth.market /\ (old.visit = s.visit \/ Fault = "market")
                          THEN old ELSE @]
Account ==
    /\ s.stage = "account"
    /\ s' = [s EXCEPT !.stage = "prompt", !.event = "sign in",
             !.profile = IF Fault = "guest" THEN Profile(1,1) ELSE Blank]

\* Login begins one private read. Its snapshot (epoch 1, serial 1)
\* may return long after a newer read, logout or a round trip through Bob.
Login ==
    /\ s.stage = "prompt"
    /\ s' = [s EXCEPT !.stage = "edit", !.epoch = 1, !.serial = 1, !.waiting = TRUE,
             !.profile = Profile(1,1), !.draft = Typed, !.event = ""]
Refresh ==
    /\ s.stage = "edit"
    /\ s' = [s EXCEPT !.stage = "ready", !.serial = 2, !.profile = Profile(1,2),
             !.depth = Depth("SOL",2,103), !.draft = IF Fault = "rewrite" THEN Empty ELSE @]
OldSnapshot ==
    /\ s.waiting /\ s.stage # "edit"
    /\ LET old == Profile(1,1)
           publish == (old.owner = Who(s.epoch) /\ (old.epoch = s.epoch \/ Fault = "aba")
                       /\ (old.serial = s.serial \/ Fault = "serial") /\ Live)
                      \/ (s.epoch = 3 /\ Fault = "foreign")
       IN s' = [s EXCEPT !.waiting = FALSE, !.profile = IF publish THEN old ELSE @,
                !.event = "oldSnapshot"]
Review ==
    /\ s.stage = "ready"
    /\ LET terms == [Order EXCEPT !.market = s.depth.market, !.owner = Who(s.epoch),
                      !.price = s.draft.price, !.size = s.draft.size]
       IN s' = [s EXCEPT !.stage = "review",
                 !.review = <<[terms |-> terms, epoch |-> s.epoch, serial |-> s.serial]>>]
Invalidate ==
    /\ s.stage = "review"
    /\ \E ok \in BOOLEAN :
       s' = [s EXCEPT !.stage = "invalid", !.serial = 3,
              !.profile = IF ok THEN Profile(1,3) ELSE Blank,
              !.mode = IF ok THEN "live" ELSE "down", !.warning = IF ok THEN "" ELSE "down"]
Confirm ==
    /\ s.stage \in {"review","invalid"}
    /\ \E storage \in BOOLEAN :
       LET card == s.review[1]
           fresh == card.epoch = s.epoch /\ card.serial = s.serial /\ Live
           allowed == fresh \/ Fault = "stale"
           persisted == allowed /\ storage
           proceed == persisted \/ (allowed /\ Fault = "storage")
           terms == IF Fault = "terms" THEN [card.terms EXCEPT !.price = s.depth.ask] ELSE card.terms
       IN s' = [s EXCEPT !.review = <<>>, !.saved = IF persisted THEN <<terms>> ELSE <<>>,
               !.stage = IF proceed THEN "saved" ELSE IF allowed THEN "storage" ELSE "denied",
               !.view = IF proceed THEN "checking" ELSE "empty", !.draft = Empty]
Send ==
    /\ s.stage = "saved"
    /\ s' = [s EXCEPT !.stage = "sent", !.sends = @ + 1, !.ingress = I!Receive(@,0)]
SecondEnter ==
    /\ s.stage = "sent" /\ Live /\ ~Known /\ ~s.doubled
    /\ s' = [s EXCEPT !.doubled = TRUE, !.sends = IF Fault = "double" THEN @ + 1 ELSE @,
             !.ingress = IF Fault = "double" THEN I!Receive(@,0) ELSE @]

\* The authenticated update can execute independently of the active tab.
\* Forget erases response data without undoing either Rechain owner.
Execute ==
    /\ s.ingress.status = "received"
    /\ \E lose \in BOOLEAN :
       LET result == R!Dispatch(s.chain,Owners,s.saved[1],Reduce,TRUE,FALSE)
           response == I!Respond(I!Start(s.ingress,0),0,"replied",s.saved[1])
       IN s' = [s EXCEPT !.chain = IC!Commit(@,result.state,result.kind = "commit",TRUE),
                !.ingress = IF lose THEN I!Forget(response) ELSE response,
                !.connection = IF lose /\ s.epoch = 1 /\ s.connection = "lost" THEN "missed" ELSE @,
                !.event = "executed",
                !.view = IF lose /\ Fault = "loss" /\ Owner THEN "refused" ELSE @]
Reply ==
    /\ I!HasResponse(s.ingress) /\ ~s.delivered
    /\ LET valid == s.epoch = 1 /\ Live /\ s.ingress.payload = Order
           publish == valid \/ (Fault = "oldReply" /\ s.epoch = 5)
       IN s' = [s EXCEPT !.delivered = TRUE, !.event = "reply",
                !.view = IF publish THEN "posted" ELSE @, !.source = IF publish THEN 1 ELSE @]
Disconnect ==
    /\ s.stage = "sent" /\ ~Known /\ s.connection = "initial"
    /\ s' = [s EXCEPT !.connection = "lost", !.mode = "down", !.warning = "down",
             !.profile = Blank, !.serial = 3]
Reconnect ==
    /\ s.stage = "sent" /\ s.connection \in {"lost","missed"}
    /\ s' = [s EXCEPT !.connection = IF @ = "missed" THEN "recovered" ELSE "back",
             !.mode = "live", !.warning = "",
             !.profile = Profile(1,3)]
Status ==
    /\ Owner /\ Live /\ s.view = "checking" /\ s.stage \in {"sent","return"}
    /\ s' = [s EXCEPT !.event = IF Posted THEN "receipt" ELSE "absent",
             !.view = IF Posted THEN "posted" ELSE IF Fault = "absence" THEN "refused" ELSE @,
             !.source = IF Posted THEN s.epoch ELSE @,
             !.sends = IF Fault = "resend" THEN @ + 1 ELSE @]
NextReview ==
    /\ Owner /\ Live /\ s.stage \in {"sent","return"} /\ Saved /\ s.nextKey = 0
    /\ s' = [s EXCEPT !.nextKey = IF Known \/ Fault = "open" THEN 10 ELSE 0,
             !.event = "next"]

\* A memory-only reload destroys the actor, cached profile, draft and
\* authorization to dispatch. The owner-scoped durable record survives.
Reload ==
    /\ s.stage \in {"review","saved","sent"}
    /\ s' = [s EXCEPT !.stage = "boot", !.epoch = 2, !.serial = 0,
             !.mode = "loading", !.warning = "loading", !.draft = Empty,
             !.profile = IF Fault = "clear" THEN @ ELSE Blank,
             !.review = <<>>, !.view = "empty", !.source = 0, !.nextKey = 0,
             !.left = CASE ~Saved -> "before" [] s.sends = 0 -> "unsent"
                       [] ~Posted -> "inflight" [] Known -> "known" [] OTHER -> "committed",
             !.saved = IF Fault = "erase" THEN <<>> ELSE @, !.event = "reload"]
Bob ==
    /\ s.stage = "guest" /\ Live
    /\ s' = [s EXCEPT !.stage = "bob", !.epoch = 3, !.serial = 1,
             !.profile = Profile(3,1), !.event = "bob",
             !.view = IF Fault = "leak" /\ Saved THEN "checking" ELSE "empty"]
Logout ==
    /\ s.stage = "bob"
    /\ s' = [s EXCEPT !.stage = "out", !.epoch = 4, !.profile = Blank,
             !.serial = 0, !.view = "empty", !.event = "logout"]
Return ==
    /\ s.stage = "out"
    /\ s' = [s EXCEPT !.stage = "return", !.epoch = 5, !.profile = Profile(5,1),
             !.serial = 1, !.view = IF Saved THEN "checking" ELSE "empty",
             !.event = "return",
             !.sends = IF Saved /\ Fault = "auto" THEN @ + 1 ELSE @]

Next == Boot \/ TryOffline \/ RetryBoot \/ EditLink \/ Switch \/ EditOther \/ Back
        \/ OldDepth \/ Account \/ Login \/ Refresh \/ OldSnapshot \/ Review \/ Invalidate
        \/ Confirm \/ Send \/ SecondEnter \/ Execute \/ Reply \/ Disconnect \/ Reconnect
        \/ Status \/ NextReview \/ Reload \/ Bob \/ Logout \/ Return \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

SessionSafety ==
    /\ s.warning = (IF Live THEN "" ELSE s.mode)
    /\ (s.stage \in {"blocked","retry"} => Who(s.epoch) = "guest")
    /\ s.route = (IF s.visit = 1 THEN <<"SOL","BTC">> ELSE <<"SOL">>)
    /\ s.depth.market = s.route[Len(s.route)] /\ s.depth.visit = s.visit
    /\ (s.stage \in {"other","back","account","prompt"} => s.draft = Empty)
    /\ (s.stage \in {"ready","review"} => s.draft = Typed)
    /\ (s.stage = "review" => s.review[1].terms = Order)
    /\ s.profile = (IF Who(s.epoch) = "guest" \/ ~Live THEN Blank ELSE Profile(s.epoch,s.serial))
    /\ (~Owner => s.view = "empty" /\ s.review = <<>> /\ s.nextKey = 0)
    /\ (s.epoch \in {2,3,4,5} => s.draft = Empty /\ s.review = <<>>)
    /\ s.saved \in {<<>>,<<Order>>}
    /\ (s.stage = "saved" => Saved /\ s.serial = 2 /\ Live /\ s.epoch = 1)
    /\ (s.left = "before" => ~Saved /\ s.sends = 0)
    /\ (s.left = "unsent" => Saved /\ s.sends = 0)
    /\ (s.left \in {"inflight","committed","known"} => Saved /\ s.sends = 1)
    /\ s.sends \in 0..Len(s.saved)
    /\ (s.sends = 1) = (s.ingress.status # "absent")
    /\ (Saved /\ Owner => s.view \in {"checking","posted"})
    /\ (~Saved => s.view = "empty")
    /\ (Known => Posted /\ Owner /\ s.source = s.epoch)
    /\ (~Known => s.source = 0)
    /\ (s.nextKey # 0 => Known /\ s.nextKey # Order.key)
    /\ (Posted = (s.ingress.status \in {"replied","done"}))
    /\ s.chain.history \in {<<>>,<<Order>>} /\ s.chain.memory.orders = s.chain.history
    /\ s.chain.memory.wallet = (IF Posted THEN [free |-> 47798, held |-> 202202] ELSE Start.wallet)
    /\ R!Replays(Start,Owners,Reduce,s.chain)

NeverDemo == ~(s.stage = "retry" /\ s.mode = "demo" /\ s.epoch = 0 /\ s.sends = 0)
NeverDown == ~(s.stage = "retry" /\ s.mode = "down" /\ s.epoch = 0 /\ s.sends = 0)
NeverStartup == ~(s.stage = "link" /\ s.event = "down" /\ Live)
NeverBack == ~(s.stage = "prompt" /\ s.epoch = 0 /\ s.visit = 2 /\ s.depth.ask = 102
               /\ s.event = "sign in" /\ s.draft = Empty /\ s.profile = Blank)
NeverEdit == ~(s.stage = "ready" /\ s.depth.ask = 103 /\ s.draft = Typed /\ s.serial = 2)
NeverSerial == ~(s.event = "oldSnapshot" /\ s.epoch = 1 /\ s.serial = 2 /\ s.profile = Profile(1,2))
NeverStale == ~(s.stage = "denied" /\ s.serial = 3 /\ Live /\ ~Saved /\ s.sends = 0)
NeverOutage == ~(s.stage = "denied" /\ ~Live /\ s.profile = Blank /\ ~Saved /\ s.sends = 0)
NeverStorage == ~(s.stage = "storage" /\ ~Saved /\ s.sends = 0)
NeverBefore == ~(s.stage = "return" /\ s.left = "before" /\ ~Saved /\ s.sends = 0)
NeverUnsent == ~(s.stage = "return" /\ s.left = "unsent" /\ s.event = "absent"
                 /\ s.view = "checking" /\ Saved /\ s.sends = 0)
NeverForeign == ~(s.epoch = 3 /\ s.event = "oldSnapshot" /\ s.profile = Profile(3,1)
                  /\ Saved /\ s.view = "empty")
NeverCleared == ~(s.epoch = 4 /\ s.event = "logout" /\ s.profile = Blank /\ Saved)
NeverABA == ~(s.epoch = 5 /\ s.event = "oldSnapshot" /\ s.profile = Profile(5,1) /\ Saved)
NeverOnce == ~(s.doubled /\ Posted /\ s.sends = 1 /\ Known /\ s.event = "reply")
NeverWait == ~(s.event = "next" /\ s.view = "checking" /\ s.nextKey = 0 /\ s.sends = 1)
NeverDistinct == ~(s.event = "next" /\ s.nextKey = 10 /\ Known /\ Posted /\ s.sends = 1)
NeverUnknown == ~(s.ingress.status = "done" /\ s.view = "checking" /\ Posted /\ s.doubled)
NeverReconnect == ~(s.connection = "recovered" /\ s.epoch = 1 /\ s.ingress.status = "done"
                    /\ s.event = "receipt" /\ Known /\ s.sends = 1)
NeverAway == ~(s.epoch = 3 /\ s.left = "inflight" /\ s.event = "executed" /\ Posted /\ s.view = "empty")
NeverOldReply == ~(s.epoch = 5 /\ s.event = "reply" /\ s.view = "checking" /\ Posted /\ s.source = 0)
NeverRecovered == ~(s.epoch = 5 /\ s.left = "committed" /\ s.ingress.status = "done"
                    /\ s.event = "receipt" /\ Known /\ s.source = 5 /\ s.sends = 1)
NeverReboot == ~(s.stage = "guest" /\ s.event = "demo" /\ Live /\ Saved /\ s.view = "empty")
=============================================================================
