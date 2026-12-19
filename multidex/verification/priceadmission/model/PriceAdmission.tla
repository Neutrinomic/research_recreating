------------------------ MODULE PriceAdmission ------------------------
EXTENDS Integers, Sequences
IC == INSTANCE ICRules
I == INSTANCE ICIngress
C == INSTANCE ICClock
R == INSTANCE Rechain
CONSTANT Fault
VARIABLE s
vars == <<s>>
Owners == <<"venue">>

\* The original guard uses raw open opposite orders. No self, funding,
\* expiry, AMM enablement or later execution filter is applied there.
Quote(buy,p) == [buy |-> buy,p |-> p,status |-> "open",kind |-> "wallet",due |-> 0]
Ask(p) == Quote(FALSE,p)
Bid(p) == Quote(TRUE,p)
Opposite(q,a,local) ==
    /\ q.buy#a.b.buy \/ Fault = "side"
    /\ q.status="open" \/ (q.status="partial" /\ Fault # "partial")
       \/ (q.status="closed" /\ Fault = "closed")
    /\ q.kind#"self" \/ Fault # "self"
    /\ q.kind#"amm" \/ (~local /\ Fault # "amm")
    /\ ~local \/ q.due=0 \/ a.t<q.due \/ Fault = "expiry"
Best(a,local) ==
    LET book == {q \in a.book : Opposite(q,a,local)}
        prices == {q.p : q \in book}
        useMin == a.b.buy # (Fault = "worst")
    IN IF prices={} THEN 0
       ELSE CHOOSE p \in prices : \A x \in prices : IF useMin THEN p<=x ELSE p>=x
Cross(buy,p,touch) ==
    IF touch=0 THEN Fault = "empty"
    ELSE IF p=touch THEN Fault # "equal"
    ELSE IF buy THEN p>touch ELSE p<touch

\* Direct Motoko branch, main.mo:13933-13968. Input is a positive
\* limit in E8 ticks. Original syntax/type guards run before this.
Original(a) ==
    LET m == a.m.price
        p == a.b.price
        room == (m*500) \div 10000
        lo == IF room>m THEN 0 ELSE m-room
        touch == Best(a,FALSE)
    IN IF ~a.m.pool \/ m=0 THEN "ok"
       ELSE IF p>m*100 THEN "high"
       ELSE IF p*100<m THEN "low"
       ELSE IF Cross(a.b.buy,p,touch) /\ (p<lo \/ p>m+room) THEN "collar"
       ELSE "ok"

\* Proposed local gate for a published custody reference. Failure to
\* establish a usable reference is a preflight stop before cancellation.
Fresh(a) ==
    /\ a.m.pool /\ a.m.price>0 /\ a.m.round>0
    /\ a.b.epoch=a.m.epoch \/ Fault = "epoch"
    /\ 0<a.m.observed /\ a.m.observed<=a.m.applied
    /\ a.m.applied<=a.t \/ Fault = "future"
    /\ a.t-a.m.observed<180
       \/ (a.t-a.m.observed=180 /\ Fault # "ageEdge") \/ Fault = "stale"
Ceiling100(n) == ((n-1) \div 100)+1
Local(a) ==
    LET m == a.m.price
        p == a.b.price
        touch == Best(a,TRUE)
        x == IF Fault = "execution" /\ touch>0 THEN touch ELSE p
        gap == IF x>=m THEN x-m ELSE m-x
        room == (m+(IF Fault = "roundUp" THEN 19 ELSE 0)) \div 20
        upper == Ceiling100(p)>m \/ (Fault = "upperEdge" /\ p=m*100)
        lower == p<(IF Fault = "lowFloor" THEN m \div 100 ELSE Ceiling100(m))
        tight == Cross(a.b.buy,p,touch) /\ (gap>room \/ (gap=room /\ Fault = "strict"))
    IN IF ~Fresh(a) /\ Fault # "unpriced" THEN "unavailable"
       ELSE IF tight /\ Fault = "priority" THEN "collar"
       ELSE IF upper THEN "high"
       ELSE IF lower THEN "low"
       ELSE IF tight THEN "collar"
       ELSE "ok"

\* For one modeled lot a buy at p costs p quote atoms plus a 10 bps
\* ceiling. The ask reserves one base lot. The old parent is same-side.
\* Rule 1 already belongs to legacy unguarded staged replacements.
\* A preview has no authority to cancel. A new update carries the
\* customer's reviewed publication and best opposing price, including
\* the absence of that price. Quote mapping 1 is test-only.
Terms(buy,p) == [buy |-> buy,price |-> p,old |-> 20,key |-> 21,epoch |-> 1,due |-> 215,
    rule |-> 2,asset |-> 1,conversion |-> 1,round |-> 7,mark |-> 1001,touch |-> 0]
Mark(m) == [pool |-> TRUE,enabled |-> TRUE,price |-> m,round |-> 7,
    observed |-> 20,applied |-> 21,epoch |-> 1,asset |-> 1,conversion |-> 1]
Fact(buy,p,book) ==
    LET a == [b |-> Terms(buy,p),book |-> book,m |-> Mark(1001),t |-> 200]
    IN [a EXCEPT !.b.touch=Best(a,TRUE)]
Authorized(a) ==
    /\ a.b.rule=2 \/ Fault = "policy"
    /\ a.b.asset=a.m.asset \/ Fault = "market"
    /\ a.b.conversion=a.m.conversion \/ Fault = "conversion"
    /\ a.b.round=a.m.round \/ Fault = "round"
    /\ a.b.mark=a.m.price \/ Fault = "mark"
    /\ a.b.touch=Best(a,TRUE) \/ Fault = "touch"
    /\ a.t<a.b.due \/ Fault = "deadline"
Receipt(a,c) == [terms |-> a.b,code |-> c,when |-> a.t,rule |-> 2,
    mark |-> IF Fault = "saveTime" THEN [a.m EXCEPT !.observed=a.t] ELSE a.m,
    touch |-> IF Fault = "saveTouch" THEN 0 ELSE Best(a,TRUE),cancelled |-> TRUE,parked |-> c="ok"]
Empty == [Receipt(Fact(TRUE,1,{}),"empty") EXCEPT !.cancelled=FALSE,!.when=0,!.rule=0]
Initial(buy) == [venue |-> [free |-> IF buy THEN 11997 ELSE 1,
    held |-> IF buy THEN 3003 ELSE 2,parent |-> TRUE,child |-> FALSE,saved |-> Empty]]
D == s.chain.memory.venue
Cost(b) == IF b.buy THEN b.price+(b.price+999) \div 1000 ELSE 1
Reduce(owner,d,a) ==
    LET gate == Local(a)
        available == d.free+d.held
        funds == Cost(a.b)<=available
        code == IF ~funds /\ Fault = "fundsFirst" THEN "funds"
                ELSE IF gate#"ok" THEN gate
                ELSE IF ~funds THEN "funds" ELSE "ok"
        q == IF code="ok" THEN Cost(a.b) ELSE 0
        changed == [d EXCEPT !.free=available-q,!.held=q,!.parent=FALSE,
            !.child=code="ok",!.saved=Receipt(a,code)]
    IN IF d.saved#Empty THEN
          IF d.saved.terms#a.b /\ Fault # "terms" THEN R!Refuse("conflict")
          ELSE IF Fault = "recheck" THEN R!Refuse(gate)
          ELSE IF Fault = "again" THEN R!Accept(changed)
          ELSE R!Refuse(d.saved.code)
       ELSE IF gate="unavailable" /\ Fault # "pull" THEN R!Refuse(gate)
       ELSE IF gate#"unavailable" /\ ~Authorized(a) THEN R!Refuse("review")
       ELSE IF code#"ok" /\ Fault = "undo" THEN R!Refuse(code)
       ELSE R!Accept(changed)

\* Independent script expectations. Probes inspect prices only. A
\* replacement may record a cancellation even on a business refusal.
Probe(buy,p,book,why) == [a |-> Fact(buy,p,book),original |-> why,
    answer |-> why,mode |-> "preview",write |-> FALSE,hold |-> 0]
Buy(p,book,k) == Probe(TRUE,p,book,k)
Sell(p,book,k) == Probe(FALSE,p,book,k)
Using(x,m) == [x EXCEPT !.a.m=Mark(m)]
Different(x,why) == [x EXCEPT !.answer=why]
Submit(x,n) == [x EXCEPT !.mode="submit",!.write=TRUE,!.hold=n]
Stop(x) == [x EXCEPT !.mode="submit",!.write=FALSE]
Replay(x,why) == [x EXCEPT !.a.t=220,!.answer=why,!.mode="replay",!.write=FALSE]
Reprice(x,why) == [Replay(x,why) EXCEPT !.a.t=201,!.a.m.observed=200,
     !.a.m.applied=201,!.a.m.price=1000,!.a.m.round=8]
Later(x,why) == [Reprice(x,why) EXCEPT !.a.t=220]
CaseOf(k,path) == [id |-> k,path |-> path]
NoPool == [Buy(100101,{Ask(1)},"ok") EXCEPT !.a.m.pool=FALSE]
NoPrice == Using(Sell(1,{Bid(1100)},"ok"),0)
High == Buy(1052,{Ask(1000)},"collar")
Low == Sell(950,{Bid(1000)},"collar")
Open == Buy(1052,{},"ok")
Expired == [Ask(1052) EXCEPT !.due=200]
Old == [Open EXCEPT !.a.m.observed=19]
Future == [Open EXCEPT !.a.m.applied=201]
Epoch == [Open EXCEPT !.a.m.epoch=2]
Tests == {
  CaseOf("wideBuy",<<Buy(10,{},"low"),Buy(11,{},"ok"),Buy(100100,{},"ok"),
     Submit(Buy(100101,{Ask(1)},"high"),0)>>),
  CaseOf("wideSell",<<Sell(100101,{},"high"),Sell(100100,{},"ok"),Sell(11,{},"ok"),
     Submit(Sell(10,{Bid(1100)},"low"),0)>>),
  CaseOf("bid",<<Buy(950,{Ask(900)},"collar"),Buy(951,{Ask(900)},"ok"),
     Buy(1051,{Ask(900)},"ok"),Submit(High,0)>>),
  CaseOf("ask",<<Sell(1052,{Bid(1100)},"collar"),Sell(1051,{Bid(1100)},"ok"),
     Sell(951,{Bid(1100)},"ok"),Submit(Low,0)>>),
  CaseOf("touchBuy",<<Buy(1052,{Ask(1053)},"ok"),Submit(Buy(1052,{Ask(1052)},"collar"),0)>>),
  CaseOf("touchSell",<<Sell(950,{Bid(949)},"ok"),Submit(Sell(950,{Bid(950)},"collar"),0)>>),
  CaseOf("tick",<<Using(Buy(18,{Ask(17)},"collar"),19),Using(Buy(19,{Ask(17)},"ok"),19),
     Using(Buy(20,{Ask(17)},"collar"),19),Using(Buy(19,{Ask(17)},"ok"),20),
     Using(Buy(21,{Ask(17)},"ok"),20)>>),
  CaseOf("best",<<Buy(1052,{Ask(1100),Ask(1000)},"collar"),
     Sell(950,{Bid(900),Bid(1000)},"collar"),Buy(1052,{Bid(1000)},"ok"),
     Buy(1052,{[Ask(1000) EXCEPT !.status="closed"]},"ok"),
     Buy(1052,{[Ask(1000) EXCEPT !.status="partial"]},"collar"),
     Buy(1052,{[Ask(1000) EXCEPT !.kind="self"]},"collar")>>),
  CaseOf("unswept",<<Different(Buy(1052,{Expired},"collar"),"ok"),
     Buy(1052,{[Expired EXCEPT !.due=201]},"collar"),
     Different(Buy(1052,{[Ask(1000) EXCEPT !.kind="amm"]},"collar"),"ok"),
     [High EXCEPT !.a.m.enabled=FALSE]>>),
  CaseOf("missing",<<Stop(Different(NoPool,"unavailable"))>>),
  CaseOf("zero",<<Stop(Different(NoPrice,"unavailable"))>>),
  CaseOf("clock",<<Stop(Different(Old,"unavailable"))>>),
  CaseOf("ahead",<<Stop(Different(Future,"unavailable"))>>),
  CaseOf("rotation",<<Stop(Different(Epoch,"unavailable"))>>),
  CaseOf("policy",<<[Stop(Different(Open,"review")) EXCEPT !.a.b.rule=1]>>),
  CaseOf("market",<<[Stop(Different(Open,"review")) EXCEPT !.a.m.asset=2]>>),
  CaseOf("conversion",<<[Stop(Different(Open,"review")) EXCEPT !.a.m.conversion=2]>>),
  CaseOf("round",<<[Stop(Different(Open,"review")) EXCEPT !.a.m.round=8]>>),
  CaseOf("mark",<<[Stop(Different(Open,"review")) EXCEPT !.a.m.price=1002]>>),
  CaseOf("touch",<<Open,[Stop(Different(High,"review")) EXCEPT !.a.b=Open.a.b]>>),
  CaseOf("deadline",<<[Stop(Different(Open,"review")) EXCEPT !.a.b.due=200]>>),
  CaseOf("funds",<<Submit(Different(Buy(20000,{},"ok"),"funds"),0)>>),
  CaseOf("print",<<Buy(1001,{Ask(11)},"ok"),Submit(Buy(1001,{Ask(11)},"ok"),1003)>>),
  CaseOf("flat",<<Submit(High,0),[Reprice(Open,"collar") EXCEPT !.a.b=High.a.b],
     [Later(Open,"collar") EXCEPT !.a.b=High.a.b],Later(Buy(1051,{},"ok"),"conflict")>>),
  CaseOf("park",<<Submit(Open,1054),[Reprice(High,"ok") EXCEPT !.a.b=Open.a.b],
     [Later(High,"ok") EXCEPT !.a.b=Open.a.b],Later(Buy(1051,{},"ok"),"conflict")>>),
  CaseOf("changed",<<Submit(Open,1054),Replay(High,"conflict")>>),
  CaseOf("trap",<<[Stop(High) EXCEPT !.mode="trap"],Submit(High,0)>>)}
Init ==
    \E test \in Tests :
    s=[test |-> test,pc |-> 1,chain |-> R!Start(Initial(test.path[1].a.b.buy)),
        clock |-> C!Start({"venue"},199),ok |-> TRUE]
More == s.pc<=Len(s.test.path)
Move == s.test.path[s.pc]
Advance == [s EXCEPT !.pc=@+1]
Time == IF C!Now(s.clock,"venue")=Move.a.t THEN s.clock ELSE C!Advance(s.clock,"venue",Move.a.t)
Preview ==
    /\ More /\ Move.mode="preview"
    /\ s'=[Advance EXCEPT !.clock=Time,!.ok=@ /\ Original(Move.a)=Move.original
           /\ Local(Move.a)=Move.answer /\ C!Now(Time,"venue")=Move.a.t]
Expected(a) ==
    LET total == IF a.b.buy THEN 15000 ELSE 3
    IN [D EXCEPT !.parent=FALSE,!.child=Move.answer="ok",!.held=Move.hold,
        !.free=total-Move.hold,!.saved=[terms |-> a.b,code |-> Move.answer,when |-> 200,rule |-> 2,
            mark |-> Mark(1001),touch |-> a.b.touch,cancelled |-> TRUE,parked |-> Move.answer="ok"]]
Apply ==
    LET a == Move.a
        trap == Move.mode="trap"
        turn == I!Start(I!Receive(I!Entry(250),a.t),a.t)
        r == R!Dispatch(s.chain,Owners,a,Reduce,TRUE,FALSE)
        after == IC!Commit(s.chain,r.state,~trap \/ Fault = "trap",TRUE)
        reply == IF r.kind="refusal" THEN r.reason ELSE r.state.memory.venue.saved.code
        found == r.state.memory.venue.saved
        saved == IF found=Empty \/ found.terms#a.b THEN Empty
                 ELSE IF Fault = "rewrite" /\ Move.mode="replay" THEN Receipt(a,reply)
                 ELSE found
        body == [code |-> reply,receipt |-> saved]
        sent == I!Respond(turn,a.t,IF trap THEN "rejected" ELSE "replied",body)
        expected == IF Move.write THEN [s.chain EXCEPT !.memory.venue=Expected(a),!.history=Append(@,a)]
                    ELSE s.chain
        wanted == IF Move.answer="conflict" THEN Empty ELSE expected.memory.venue.saved
    IN s'=[Advance EXCEPT !.clock=Time,!.chain=after,!.ok=@ /\ C!Now(Time,"venue")=a.t
           /\ R!Frame(s.chain,Owners,a,r) /\ Original(a)=Move.original /\ after=expected
           /\ (trap \/ sent.payload=[code |-> Move.answer,receipt |-> wanted]) /\ I!Forget(sent).status="done"]
Request == More /\ Move.mode \in {"submit","trap"} /\ Apply
Retry == More /\ Move.mode="replay" /\ Apply
Next == Preview \/ Request \/ Retry \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
PriceAdmissionSafety ==
    /\ s.ok /\ R!Replays(Initial(s.test.path[1].a.b.buy),Owners,Reduce,s.chain)
    /\ D.free+D.held=(IF s.test.path[1].a.b.buy THEN 15000 ELSE 3)
    /\ D.free>=0 /\ D.held>=0 /\ Len(s.chain.history)<=1
    /\ (D.parent <=> D.saved=Empty)
    /\ (D.child <=> D.saved.parked)
    /\ (~D.parent /\ ~D.child => D.held=0)
Done(k) == s.test.id=k /\ ~More
NeverWideBuy == ~Done("wideBuy")
NeverWideSell == ~Done("wideSell")
NeverBid == ~Done("bid")
NeverAsk == ~Done("ask")
NeverTouchBuy == ~Done("touchBuy")
NeverTouchSell == ~Done("touchSell")
NeverTick == ~Done("tick")
NeverBest == ~Done("best")
NeverUnswept == ~Done("unswept")
NeverMissing == ~Done("missing")
NeverZero == ~Done("zero")
NeverClock == ~Done("clock")
NeverAhead == ~Done("ahead")
NeverRotation == ~Done("rotation")
NeverPolicy == ~Done("policy")
NeverMarket == ~Done("market")
NeverConversion == ~Done("conversion")
NeverRound == ~Done("round")
NeverMark == ~Done("mark")
NeverTouch == ~Done("touch")
NeverDeadline == ~Done("deadline")
NeverFunds == ~Done("funds")
NeverPrint == ~Done("print")
NeverFlat == ~Done("flat")
NeverPark == ~Done("park")
NeverChanged == ~Done("changed")
NeverTrap == ~Done("trap")
=============================================================================
