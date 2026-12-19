------------------------------ MODULE Tabs ------------------------------
EXTENDS Integers, Sequences
IC == INSTANCE ICRules
I == INSTANCE ICIngress
R == INSTANCE Rechain
L == INSTANCE ICRCLedger
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* Both tabs opened their reviews while Alice's shared slot was empty.
\* The account lock spans all markets on one origin and installation.
Pages == <<"SOL","BTC">>
Card(owner,key,market,op,amount) ==
    [site |-> "local", venue |-> 7, owner |-> owner, key |-> key, market |-> market,
     op |-> op, amount |-> amount, token |-> "USD", fee |-> 1, expires |-> 10]
Reviews == <<Card("alice",31,"SOL","pull",20), Card("alice",32,"BTC","order",5)>>
Later == Card("alice",33,"BTC","order",4)
Bob == Card("bob",31,"BTC","pull",12)
AliceAt(t) == s.epoch[t] # 2
Ready == \A t \in 1..2 : s.turn[t] # "review"
Winner == Reviews[s.winner]

\* One ICRC ledger, one per-key spender subaccount and two unrelated users.
A == L!Account("alice",L!None)
B == L!Account("bob",L!None)
V == L!Account("venue",L!None)
Spender == L!Account("venue",31)
Policy == L!Policy(1,10,0,FALSE)
InitialLedger == L!Start([k \in {L!Key(A),L!Key(B),L!Key(V),L!Key(Spender)} |->
                    IF k = L!Key(A) THEN 100 ELSE IF k = L!Key(B) THEN 60 ELSE 0])
Approval == L!Approve(A.sub,Spender,21,0,10,1,31,1)
Pull == L!TransferFrom(31,A,V,20,1,31,1)
Money(a) == s.ledger.balances[L!Key(a)]
Grant == L!Allowance(s.ledger,2,A,Spender).amount

\* The two venue reducers share each recorded decision. Approval alone
\* gives no trading credit. An order holds five units of existing cash.
Owners == <<"receipt","wallet">>
Start == [receipt |-> "absent", wallet |-> [free |-> 50, held |-> 0]]
Reduce(owner,old,a) ==
    IF owner = "receipt"
    THEN CASE old = "absent" /\ a.op = "prepare" -> R!Accept("prepared")
           [] old = "absent" /\ a.op = "order" -> R!Accept("posted")
           [] old = "prepared" /\ a.op = "post" -> R!Accept("posted")
           [] OTHER -> R!Refuse("wrong phase")
    ELSE R!Accept(CASE a.op = "order" -> [old EXCEPT !.free = @ - a.card.amount, !.held = a.card.amount]
                    [] a.op = "post" -> [old EXCEPT !.free = @ + a.card.amount]
                    [] OTHER -> old)
Journal(op) ==
    LET event == [op |-> op, card |-> s.sent[1]]
        result == R!Dispatch(s.chain,Owners,event,Reduce,TRUE,FALSE)
    IN IC!Commit(s.chain,result.state,result.kind = "commit",TRUE)
Posted == s.chain.memory.receipt = "posted"
Answer(payload,lost) ==
    LET entry == I!Receive(I!Entry(10),0)
        answer == I!Respond(I!Start(entry,1),2,"replied",payload)
    IN IF lost THEN I!Forget(answer) ELSE answer

Init ==
    s = [turn |-> <<"review","review">>, lock |-> 0, empty |-> FALSE,
         epoch |-> <<1,1>>, market |-> Pages, alice |-> <<>>, bob |-> <<Bob>>,
         winner |-> 0, sent |-> <<>>, phase |-> "race", event |-> "reviews",
         ledger |-> InitialLedger, chain |-> R!Start(Start), approval |-> "none",
         response |-> "none", poll |-> <<>>, ack |-> 0, valid |-> TRUE, inspected |-> <<>>]

\* Acquire reads storage inside the lock. Save occurs before release.
\* A second tab may enter while the first bridge call is still waiting.
Acquire ==
    /\ s.lock = 0
    /\ \E t \in 1..2 :
       /\ s.turn[t] = "review"
       /\ s' = [s EXCEPT !.lock = t, !.empty = (s.alice = <<>> \/ Fault = "cached"
                   \/ (Fault = "marketLock" /\ s.alice # <<>> /\ s.alice[1].market # Pages[t]))]
Save ==
    /\ s.lock # 0
    /\ \E writable \in BOOLEAN :
       LET t == s.lock
           accept == s.empty /\ (writable \/ Fault = "storage")
           item == IF Fault = "terms" THEN [Reviews[t] EXCEPT !.amount = @ + 1] ELSE Reviews[t]
       IN s' = [s EXCEPT !.lock = 0, !.empty = FALSE,
               !.turn[t] = IF accept THEN "saved" ELSE IF s.empty THEN "failed" ELSE "blocked",
               !.winner = IF accept THEN t ELSE @,
               !.alice = IF accept /\ writable THEN <<item>> ELSE @]
Send ==
    /\ s.phase = "race" /\ s.winner # 0
    /\ s' = [s EXCEPT !.sent = <<Winner>>, !.phase = IF s.winner = 1 THEN "preparing" ELSE "placing",
             !.event = "sent"]
Prepare ==
    /\ s.phase = "preparing"
    /\ s' = [s EXCEPT !.chain = Journal("prepare"), !.phase = "approving"]

\* Change either tab during a delayed approval. The other tab keeps
\* its own principal and market. Return creates a new login epoch.
Switch ==
    /\ s.phase = "approving" /\ Ready /\ s.epoch = <<1,1>>
    /\ \E t \in 1..2 :
       s' = [s EXCEPT !.epoch[t] = 2,
             !.alice = IF Fault = "discard" THEN <<>> ELSE @, !.event = "switch"]
Return ==
    /\ \E t \in 1..2 :
       /\ s.epoch[t] = 2
       /\ s' = [s EXCEPT !.epoch[t] = 3, !.event = "return", !.inspected = <<>>]

Approve ==
    /\ s.phase = "approving" /\ Ready
    /\ \E lost \in BOOLEAN :
       LET caller == IF Fault = "redirect" /\ ~AliceAt(1) THEN "bob" ELSE s.sent[1].owner
           arg == IF Fault = "spender" THEN [Approval EXCEPT !.spender = V] ELSE Approval
           result == L!Apply(s.ledger,Policy,1,caller,arg)
           ack == Answer(result.status,lost)
       IN /\ result.status = "Ok"
          /\ s' = [s EXCEPT !.ledger = result.state, !.approval = ack.status,
                   !.phase = IF I!HasResponse(ack) \/ Fault = "blind" THEN "granted" ELSE "unknown",
                   !.event = "approval"]
Transfer ==
    /\ s.phase = "granted"
    /\ LET result == L!Apply(s.ledger,Policy,2,"venue",Pull)
       IN /\ result.status = "Ok"
          /\ s' = [s EXCEPT !.ledger = IF Fault = "unpaid" THEN @ ELSE result.state,
                   !.phase = "paid", !.event = "paid"]
Complete ==
    /\ Ready /\ s.phase \in {"placing","paid"}
    /\ \E lost \in BOOLEAN :
       LET ack == Answer(Winner.key,lost)
       IN s' = [s EXCEPT !.chain = Journal(IF s.phase = "placing" THEN "order" ELSE "post"),
                !.alice = IF Fault = "loss" /\ lost THEN <<>> ELSE @,
                !.response = ack.status, !.phase = "done", !.event = "posted"]

\* A status query reads only the original owner's receipt. One terminal
\* lookup may remain in flight while another tab acknowledges it first.
Capture ==
    /\ s.phase = "done" /\ s.poll = <<>>
    /\ \E t \in 1..2 :
       /\ AliceAt(t)
       /\ s' = [s EXCEPT !.poll = <<[tab |-> t, epoch |-> s.epoch[t], card |-> s.alice[1]]>>]
Finish(t,epoch,card,how) ==
    LET current == AliceAt(t) /\ (s.epoch[t] = epoch \/ Fault = "aba")
        exact == s.alice = <<card>> \/ (Fault = "stale" /\ how = "delay" /\ s.alice # <<>>)
        publish == (current \/ Fault = "foreign") /\ exact
        remove == publish /\ (Posted \/ Fault = "early")
        safe == AliceAt(t) /\ s.epoch[t] = epoch /\ s.alice = <<card>> /\ Posted
    IN s' = [s EXCEPT
             !.valid = (~remove \/ safe),
             !.alice = IF remove THEN <<>> ELSE @,
             !.bob = IF Fault = "other" /\ remove /\ card.key = Bob.key THEN <<>> ELSE @,
             !.market[t] = IF Fault = "market" /\ remove THEN card.market ELSE @,
             !.phase = IF remove /\ @ = "done" THEN "clear" ELSE @,
             !.ack = IF remove THEN t ELSE @,
             !.event = IF remove THEN how ELSE CASE how = "reply" -> "oldReply"
                     [] how = "delay" -> IF t = s.ack THEN "oldStatus" ELSE "oldPeer"
                     [] OTHER -> "uncertain",
             !.sent = IF how = "status" /\ Fault = "repeat" THEN Append(@,card) ELSE @,
             !.response = IF how = "reply" THEN "delivered" ELSE @,
             !.poll = IF how = "delay" THEN <<>> ELSE @]
Status ==
    /\ Ready /\ s.phase \in {"preparing","approving","granted","unknown","paid","done"}
    /\ \E t \in 1..2 :
       IF AliceAt(t) THEN Finish(t,s.epoch[t],Winner,"status")
       ELSE s' = [s EXCEPT !.event = "bobStatus",
                  !.inspected = IF Fault = "readOther" THEN s.alice ELSE s.bob]
Reply ==
    /\ s.response = "replied"
    /\ Finish(s.winner,1,Winner,"reply")
Deliver ==
    /\ s.poll # <<>>
    /\ LET p == s.poll[1] IN Finish(p.tab,p.epoch,p.card,"delay")
NewConsent ==
    /\ s.phase = "clear" /\ s.alice = <<>> /\ s.lock = 0
    /\ AliceAt(2)
    /\ s' = [s EXCEPT !.alice = <<Later>>, !.phase = "new", !.event = "fresh"]

Next == Acquire \/ Save \/ Send \/ Prepare \/ Switch \/ Return \/ Approve \/ Transfer
        \/ Complete \/ Capture \/ Status \/ Reply \/ Deliver \/ NewConsent \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

Approved == s.approval \in {"done","replied"}
Paid == s.winner = 1 /\ (s.phase = "paid" \/ Posted)
TabsSafety ==
    /\ s.valid /\ s.bob = <<Bob>> /\ s.market = Pages
    /\ (s.inspected # <<>> => s.inspected = <<Bob>> /\ 2 \in {s.epoch[1],s.epoch[2]})
    /\ ~(s.turn[1] = "saved" /\ s.turn[2] = "saved")
    /\ (s.winner = 0 => s.alice = <<>> /\ s.sent = <<>>)
    /\ (s.winner # 0 =>
         /\ s.turn[s.winner] = "saved"
         /\ s.alice = CASE s.phase = "clear" -> <<>> [] s.phase = "new" -> <<Later>>
                        [] OTHER -> <<Winner>>
         /\ s.sent = (IF s.phase = "race" THEN <<>> ELSE <<Winner>>))
    /\ (s.ack # 0) = (s.phase \in {"clear","new"})
    /\ (s.ack # 0 => Posted)
    /\ (s.approval = "done" => s.phase = "unknown" /\ ~Posted)
    /\ (Paid => s.approval = "replied")
    /\ Money(B) = 60 /\ Money(V) = (IF Paid THEN 20 ELSE 0)
    /\ Money(A) = (IF Paid THEN 78 ELSE IF Approved THEN 99 ELSE 100)
    /\ Grant = (IF Approved /\ ~Paid THEN 21 ELSE 0)
    /\ Len(s.ledger.history) = (IF Paid THEN 2 ELSE IF Approved THEN 1 ELSE 0)
    /\ (Approved => s.ledger.history[1] = [caller |-> "alice", arg |-> Approval])
    /\ (Paid => s.ledger.history[2] = [caller |-> "venue", arg |-> Pull])
    /\ Posted = (s.phase \in {"done","clear","new"})
    /\ s.chain.memory.wallet = CASE ~Posted -> Start.wallet
                                 [] s.winner = 1 -> [free |-> 70, held |-> 0]
                                 [] OTHER -> [free |-> 45, held |-> 5]
    /\ Len(s.chain.history) = CASE Posted /\ s.winner = 1 -> 2
                                [] Posted \/ s.phase \in {"approving","granted","unknown","paid"} -> 1
                                [] OTHER -> 0
    /\ (\A i \in DOMAIN s.chain.history : s.chain.history[i].card = Winner)
    /\ R!Replays(Start,Owners,Reduce,s.chain)

NeverPullFirst == ~(s.phase = "approving" /\ s.turn = <<"saved","blocked">>
                    /\ s.sent = <<Reviews[1]>> /\ s.alice = s.sent)
NeverOrderFirst == ~(s.phase = "done" /\ s.turn = <<"blocked","saved">>
                     /\ s.chain.memory.wallet.held = 5 /\ s.sent = <<Reviews[2]>>)
NeverCompete == ~(s.phase = "approving" /\ s.lock = 2 /\ ~s.empty /\ s.alice = <<Reviews[1]>>)
NeverSaved == ~(s.winner = 1 /\ s.phase = "race" /\ s.alice = <<Reviews[1]>> /\ s.sent = <<>>)
NeverFailed == ~(s.turn = <<"failed","failed">> /\ s.sent = <<>> /\ s.alice = <<>>)
NeverSender == ~(s.epoch = <<2,1>> /\ s.phase = "granted" /\ Money(A) = 99 /\ Grant = 21)
NeverPeer == ~(s.epoch = <<1,2>> /\ s.phase = "granted" /\ Money(B) = 60 /\ Grant = 21)
NeverBob == ~(s.event = "bobStatus" /\ s.epoch[2] = 2 /\ Posted /\ s.inspected = <<Bob>>)
NeverLostApproval == ~(s.phase = "unknown" /\ s.event = "uncertain" /\ Grant = 21
                       /\ Money(V) = 0 /\ s.alice = <<Reviews[1]>>)
NeverPaid == ~(s.phase = "paid" /\ Money(V) = 20 /\ Money(A) = 78 /\ Grant = 0
               /\ s.chain.memory.wallet.free = 50)
NeverReceipt == ~(s.event = "status" /\ s.response = "done" /\ s.winner = 1
                  /\ s.ack = 2 /\ s.market[2] = "BTC" /\ s.alice = <<>> /\ s.bob = <<Bob>>)
NeverRecover == ~(s.epoch[1] = 3 /\ s.ack = 1 /\ s.event = "status" /\ s.phase = "clear"
                  /\ s.response = "done" /\ s.chain.memory.wallet.free = 70)
NeverOldReply == ~(s.epoch[1] = 3 /\ s.event = "oldReply" /\ s.phase = "done" /\ s.ack = 0)
NeverOldStatus == ~(s.event = "oldPeer" /\ s.phase = "new" /\ s.alice = <<Later>>
                    /\ s.winner = 1 /\ s.ack = 2 /\ s.response = "done")
NeverDelayedReceipt == ~(s.phase = "clear" /\ s.event = "delay" /\ s.ack = 1 /\ s.winner = 1)
NeverDirect == ~(s.phase = "clear" /\ s.event = "reply" /\ s.ack = 1 /\ s.winner = 1)
=============================================================================
