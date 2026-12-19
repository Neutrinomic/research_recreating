------------------------------ MODULE Phase ------------------------------
EXTENDS Integers, Sequences
IC == INSTANCE ICRules
I == INSTANCE ICIngress
C == INSTANCE ICClock
R == INSTANCE Rechain
CONSTANT Fault
VARIABLE s
vars == <<s>>
Owners == <<"venue">>

\* The initial private sequence and the subsequently allocated public ID
\* deliberately alias. Owner key 20 is unrelated to either number.
Terms(waiting,buy,extended,price) ==
    [owner |-> 1, old |-> 20, key |-> 21, parent |-> 7, waiting |-> waiting,
     buy |-> buy, extended |-> extended, epoch |-> 1, price |-> price,
     due |-> IF extended THEN 34 ELSE 19]
Public == Terms(FALSE,TRUE,TRUE,2100)
Waiting == Terms(TRUE,TRUE,TRUE,2100)
Short == Terms(FALSE,TRUE,FALSE,2100)
Sell == Terms(FALSE,FALSE,TRUE,800)
Strict == [Public EXCEPT !.price=990]
NoConsent == [Public EXCEPT !.extended=FALSE]
Dear == [Public EXCEPT !.price=2202]
Rebased == [Public EXCEPT !.epoch=2]
Hold(buy,price,n) == IF buy THEN n*price+(n*price+999) \div 1000 ELSE n
Answer(c,cancel,seq) == [code |-> c,cancelled |-> cancel,parked |-> seq#0,sequence |-> seq]
No(c) == Answer(c,FALSE,0)
Done(c) == Answer(c,TRUE,IF c=0 THEN 8 ELSE 0)
Row(b,t,r) == [terms |-> b,time |-> t,result |-> r]
Blank == Row(Waiting,0,No(8))
Initial(buy) ==
    [venue |-> [buy |-> buy,epoch |-> 1,parent |-> "pending",seq |-> 7,id |-> 0,
        remaining |-> 3,paid |-> 0,free |-> 0,held |-> IF buy THEN 6307 ELSE 3,
        child |-> "none",childSeq |-> 0,entered |-> 0,receipt |-> Blank,
        source |-> 0,effective |-> 0]]
D == s.chain.memory.venue
\* Buy release takes one unit at 2000. Further maker fills pay 2100.
\* The sell path exchanges one base unit per fill at 2100 or better.
\* Later fills change the ticket hold while the stage snapshot stays fixed.
Fill(d,maker) ==
    LET n == d.remaining-1
        spent == IF d.buy THEN IF maker THEN 2101 ELSE 2002 ELSE 1
        reserve == Hold(d.buy,2100,n)
    IN [d EXCEPT !.parent=IF n=0 THEN "closed" ELSE "public",!.id=7,!.remaining=n,
           !.paid=@+spent,!.free=@+d.held-reserve-spent,!.held=reserve]

Approve(d,a) ==
    LET b == a.b
        row == d.receipt
        pending == d.parent="pending"
        selector == IF b.waiting THEN d.seq ELSE d.id
        amount == Hold(b.buy,b.price,1)
        refund == IF Fault = "snapshot" /\ d.remaining=1 THEN Hold(d.buy,2100,2)
                  ELSE d.held
        balance == d.free+refund
        valid == IF b.extended THEN b.due>a.t+15 /\ b.due<=a.t+60
                 ELSE b.due>a.t /\ b.due<=a.t+15
        code == IF ~valid /\ Fault # "consent" THEN 12 ELSE IF amount>balance THEN 6 ELSE 0
        reserve == IF code=0 THEN amount ELSE 0
        changed == [d EXCEPT !.parent="cancelled",!.remaining=0,
            !.free=balance-reserve,!.held=reserve,
            !.child=IF code=0 THEN "staged" ELSE "none",
            !.childSeq=IF code#0 THEN 0 ELSE IF Fault = "priority" THEN 7 ELSE 8,
            !.entered=IF code#0 THEN 0 ELSE IF Fault = "age" THEN 1 ELSE a.t,
            !.receipt=Row(b,a.t,Done(code))]
    IN IF b.owner#1 /\ Fault # "owner" THEN R!Refuse(No(8))
       ELSE IF row#Blank THEN
          IF a.op="standalone" /\ Fault # "namespace" THEN R!Refuse(No(10))
          ELSE IF row.terms#b /\ Fault # "terms" THEN R!Refuse(No(10))
          ELSE IF Fault = "recheck" /\ b.epoch#d.epoch THEN R!Refuse(No(10))
          ELSE IF Fault = "rearm" /\ row.result.parked THEN R!Accept(changed)
          ELSE R!Refuse(row.result)
       ELSE IF b.epoch#d.epoch /\ Fault # "epoch"
                 /\ ~(b.old#20 /\ Fault = "oldFirst") THEN R!Refuse(No(10))
       ELSE IF b.old#20 /\ Fault # "old" THEN R!Refuse(No(8))
       ELSE IF d.parent="closed" /\ Fault # "closed" THEN R!Refuse(No(13))
       ELSE IF pending#b.waiting /\ (pending \/ Fault # "phase") THEN R!Refuse(No(13))
       ELSE IF a.t>=10 /\ Fault # "expired"
                 /\ ~(selector#b.parent /\ Fault = "lateId") THEN R!Refuse(No(13))
       ELSE IF selector#b.parent /\ Fault # "id" THEN R!Refuse(No(10))
       ELSE IF d.buy#b.buy /\ Fault # "side" THEN R!Refuse(No(10))
       ELSE IF pending /\ a.t<4 /\ Fault # "sealed" THEN R!Refuse(No(14))
       ELSE R!Accept(changed)

EndStage(d,k,src) ==
    [d EXCEPT !.child=k,!.held=0,!.free=@+d.held,!.source=src]
Reset(d,a) ==
    LET advanced == [d EXCEPT !.epoch=@+1]
    IN IF d.child="staged" /\ Fault # "carry" THEN
        EndStage(advanced,IF a.t>=d.receipt.terms.due /\ Fault # "resetDue" THEN "expired" ELSE "reset",0)
       ELSE advanced
Publish(d,a) ==
    LET b == d.receipt.terms
        fresh == a.dispatch>d.entered \/ (a.dispatch=d.entered /\ Fault = "equal")
        timeout == b.extended /\ (a.t>=d.entered+15 \/ Fault = "early")
        valid == a.dispatch>0 /\ a.dispatch<=a.t /\ (a.epoch=d.epoch \/ Fault = "wrongRound")
              /\ (a.age<180 \/ (a.age=180 /\ Fault # "ageEdge") \/ Fault = "stale")
        buyMax == (1001*102+(IF Fault = "ceil" THEN 99 ELSE 0)) \div 100
        sellMin == (1001*98+(IF Fault = "floor" THEN 0 ELSE 99)) \div 100
        cap == IF b.buy THEN buyMax ELSE sellMin
        crossed == IF b.buy THEN b.price>cap ELSE b.price<cap
        px == IF fresh /\ Fault # "fresh" THEN b.price
              ELSE IF crossed \/ Fault = "loosen" THEN cap ELSE b.price
        amount == Hold(b.buy,px,1)
        release == [d EXCEPT !.child="public",!.effective=px,
                     !.source=IF fresh THEN a.source ELSE a.source+2,!.held=amount,!.free=@+d.held-amount]
    IN IF a.t>=b.due /\ Fault # "cutoff" THEN R!Accept(EndStage(d,"expired",0))
       ELSE IF valid /\ (fresh \/ timeout) THEN R!Accept(release)
       ELSE IF timeout /\ Fault # "strand" THEN R!Accept(EndStage(d,"refunded",5))
       ELSE R!Refuse(No(7))

Reduce(owner,d,a) ==
    CASE a.op="release" -> R!Accept(Fill(d,FALSE))
      [] a.op="maker" -> R!Accept(Fill(d,TRUE))
      [] a.op="publish" -> Publish(d,a)
      [] a.op="epoch" -> R!Accept(Reset(d,a))
      [] OTHER -> Approve(d,a)
Dispatch(c,a) ==
    LET r == R!Dispatch(c,Owners,a,Reduce,TRUE,FALSE)
        after == IC!Commit(c,r.state,~a.trap \/ Fault = "trap",TRUE)
        code == CASE a.trap -> No(99)
                  [] r.kind="refusal" -> r.reason
                  [] a.op="replace" -> after.memory.venue.receipt.result
                  [] OTHER -> No(0)
        e == I!Start(I!Receive(I!Entry(100),a.t),a.t)
        sent == I!Respond(e,a.t,IF a.trap THEN "rejected" ELSE "replied",code)
        gone == I!Forget(sent)
    IN [chain |-> after,reply |-> code,ok |-> R!Frame(c,Owners,a,r) /\
        sent.payload=code /\ gone.status="done" /\ I!Prune(gone,101).status="absent"]

\* Each event carries a separate expected outcome. No expected result
\* enters the journal. Both slots and accounting are checked per message.
Event(op,t,b) == [op |-> op,t |-> t,b |-> b,epoch |-> 1,age |-> 0,source |-> 1,dispatch |-> 0,trap |-> FALSE]
Step(a,answer,write,k,src,px,held) ==
    [a |-> a,answer |-> answer,write |-> write,k |-> k,src |-> src,px |-> px,held |-> held]
Simple(a,k) == Step(a,No(0),TRUE,k,0,0,0)
Release == Simple(Event("release",3,Public),"public")
Maker == Simple(Event("maker",4,Public),"public")
Final == Simple(Event("maker",5,Public),"closed")
Raise(t,k) == Simple(Event("epoch",t,Public),k)
Ask(b,h) == Step(Event("replace",4,b),Done(0),TRUE,"staged",0,0,h)
Buy == Ask(Public,2103)
Refused == Step(Event("replace",4,Dear),Done(6),TRUE,"none",0,0,0)
Stop(t,b,c) == Step(Event("replace",t,b),No(c),FALSE,"",0,0,0)
Retry(t,b,c) == [Stop(t,b,c) EXCEPT !.answer=Done(c)]
Tick(t,dispatch,k,src,px,h) ==
    Step([Event("publish",t,Public) EXCEPT !.dispatch=dispatch],No(0),TRUE,k,src,px,h)
Anchor(age,k,src,px,h) == [Tick(19,3,k,src,px,h) EXCEPT !.a.age=age,!.a.source=2]
Wait(t,dispatch) == [Tick(t,dispatch,"",0,0,0) EXCEPT !.answer=No(7),!.write=FALSE]
CaseOf(k,buy,path) == [id |-> k,buy |-> buy,path |-> path]
Tests == {
    CaseOf("trap",TRUE,<<[Stop(4,Waiting,99) EXCEPT !.a.trap=TRUE],Ask(Waiting,2103)>>),
    CaseOf("alias",TRUE,<<Release,Maker,Stop(4,Waiting,13),Buy,Retry(5,Public,0)>>),
    CaseOf("sealed",TRUE,<<Stop(3,Waiting,14),Stop(4,Public,13),Ask(Waiting,2103)>>),
    CaseOf("identity",TRUE,<<Release,Stop(4,[Public EXCEPT !.owner=2],8),
       Stop(4,[Public EXCEPT !.old=19],8),Stop(4,[Public EXCEPT !.parent=6],10),
       Stop(4,[Public EXCEPT !.buy=FALSE],10),Buy>>),
    CaseOf("late",TRUE,<<Release,Maker,Stop(10,Public,13),Stop(10,[Public EXCEPT !.parent=6],13)>>),
    CaseOf("closed",TRUE,<<Release,Maker,Final,Stop(5,Public,13)>>),
    CaseOf("policy",TRUE,<<Release,Step(Event("replace",4,NoConsent),Done(12),TRUE,"none",0,0,0),
         Retry(5,NoConsent,12),Stop(5,Public,10)>>),
    CaseOf("funds",TRUE,<<Release,Maker,Refused,Raise(5,"none"),Retry(6,Dear,6)>>),
    CaseOf("key",TRUE,<<Release,Buy,[Stop(5,Public,10) EXCEPT !.a.op="standalone"],
       Stop(5,Waiting,10),Stop(6,Short,10),Stop(7,Rebased,10),Stop(7,NoConsent,10),
       Stop(7,[Public EXCEPT !.owner=2],8)>>),
    CaseOf("epoch",TRUE,<<Release,Maker,Raise(4,"none"),Stop(4,Public,10),
       Stop(4,[Public EXCEPT !.old=19],10),Ask(Rebased,2103)>>),
    CaseOf("reset",TRUE,<<Release,Buy,Raise(5,"reset"),Retry(6,Public,0)>>),
    CaseOf("same",TRUE,<<Release,Maker,Buy,Wait(5,4),Wait(18,4),
       Tick(19,4,"public",3,1021,1023),Retry(20,Public,0)>>),
    CaseOf("ask",FALSE,<<Release,Maker,Ask(Sell,1),Tick(19,3,"public",3,981,1)>>),
    CaseOf("strict",TRUE,<<Release,Ask(Strict,991),Tick(19,3,"public",3,990,991)>>),
    CaseOf("fresh",TRUE,<<Release,Buy,[Wait(6,5) EXCEPT !.a.epoch=2],
       Tick(19,5,"public",1,2100,2103)>>),
    CaseOf("edge",TRUE,<<Release,Buy,Anchor(180,"public",4,1021,1023)>>),
    CaseOf("stale",TRUE,<<Release,Buy,Anchor(181,"refunded",5,0,0)>>),
    CaseOf("absent",TRUE,<<Ask(Waiting,2103),Tick(19,0,"refunded",5,0,0)>>),
    CaseOf("short",TRUE,<<Release,Ask(Short,2103),Tick(19,18,"expired",0,0,0)>>),
    CaseOf("due",TRUE,<<Release,Buy,Tick(34,33,"expired",0,0,0)>>),
    CaseOf("race",TRUE,<<Release,Buy,Raise(34,"expired"),Retry(34,Public,0)>>)}
Init ==
    \E test \in Tests : s=[test |-> test,pc |-> 1,chain |-> R!Start(Initial(test.buy)),
        clock |-> C!Start({"venue"},1),ok |-> TRUE]
More == s.pc<=Len(s.test.path)
Move == s.test.path[s.pc]
Expected(d,a) ==
    LET q == Move.held
        balance == (IF d.buy THEN 6307 ELSE 3)-d.paid
    IN CASE a.op="release" -> [d EXCEPT !.parent="public",!.id=7,!.remaining=2,
                 !.paid=IF d.buy THEN 2002 ELSE 1,!.free=IF d.buy THEN 100 ELSE 0,
                 !.held=IF d.buy THEN 4205 ELSE 2]
         [] a.op="maker" /\ d.remaining=1 -> [d EXCEPT !.parent="closed",!.remaining=0,
                 !.paid=6204,!.held=0,!.free=103]
         [] a.op="maker" /\ d.remaining>1 -> [d EXCEPT !.remaining=1,!.paid=IF d.buy THEN 4103 ELSE 2,
                 !.free=IF d.buy THEN 101 ELSE 0,!.held=IF d.buy THEN 2103 ELSE 1]
         [] a.op="replace" -> [d EXCEPT !.parent="cancelled",!.remaining=0,
                 !.receipt=Row(a.b,a.t,Move.answer),!.child=Move.k,
                 !.childSeq=Move.answer.sequence,!.entered=IF q>0 THEN 4 ELSE 0,
                 !.free=balance-q,!.held=q]
         [] a.op="epoch" -> [d EXCEPT !.epoch=2,!.child=Move.k,
                 !.free=IF d.child="staged" THEN balance ELSE @,
                 !.held=IF d.child="staged" THEN 0 ELSE @]
         [] OTHER -> [d EXCEPT !.child=Move.k,!.source=Move.src,!.effective=Move.px,
                 !.free=balance-q,!.held=q]
Apply ==
    LET a == Move.a
        clock == IF a.t=C!Now(s.clock,"venue") THEN s.clock
                 ELSE C!Advance(s.clock,"venue",a.t)
        x == Dispatch(s.chain,a)
        expect == IF Move.write THEN [s.chain EXCEPT !.history=Append(@,a),
                   !.memory.venue=Expected(D,a)] ELSE s.chain
    IN s'=[s EXCEPT !.pc=@+1,!.chain=x.chain,!.clock=clock,
        !.ok=@ /\ C!Now(clock,"venue")=a.t /\ x.ok /\ x.reply=Move.answer /\ x.chain=expect]
Request == More /\ Move.a.op \in {"replace","standalone"} /\ Apply
Trade == More /\ Move.a.op \in {"maker","release"} /\ Apply
PublishStep == More /\ Move.a.op="publish" /\ Apply
Epoch == More /\ Move.a.op="epoch" /\ Apply
Next == Request \/ Trade \/ PublishStep \/ Epoch \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
PhaseSafety ==
    /\ s.ok /\ R!Replays(Initial(s.test.buy),Owners,Reduce,s.chain)
    /\ D.free+D.held+D.paid=(IF D.buy THEN 6307 ELSE 3)
    /\ D.free>=0 /\ D.held>=0
    /\ (D.parent="cancelled" <=> D.receipt#Blank)
    /\ (D.child#"none" => D.receipt.result=Done(0) /\ D.childSeq>D.seq /\ D.entered=4)
    /\ (D.child="public" => D.held=Hold(D.buy,D.effective,1))
    /\ (D.source \in {3,4} => D.receipt.terms.extended /\ C!Now(s.clock,"venue")>=D.entered+15)
Finished(k) == s.test.id=k /\ ~More
NeverTrap == ~Finished("trap")
NeverAlias == ~Finished("alias")
NeverSealed == ~Finished("sealed")
NeverIdentity == ~Finished("identity")
NeverLate == ~Finished("late")
NeverClosed == ~Finished("closed")
NeverPolicy == ~Finished("policy")
NeverFunds == ~Finished("funds")
NeverKey == ~Finished("key")
NeverEpoch == ~Finished("epoch")
NeverReset == ~Finished("reset")
NeverSame == ~Finished("same")
NeverAsk == ~Finished("ask")
NeverStrict == ~Finished("strict")
NeverFresh == ~Finished("fresh")
NeverEdge == ~Finished("edge")
NeverStale == ~Finished("stale")
NeverAbsent == ~Finished("absent")
NeverShort == ~Finished("short")
NeverDue == ~Finished("due")
NeverRace == ~Finished("race")
=============================================================================
