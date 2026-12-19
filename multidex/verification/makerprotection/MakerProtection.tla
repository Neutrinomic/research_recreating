-------------------------- MODULE MakerProtection --------------------------
EXTENDS Naturals, Sequences, FiniteSets
C == INSTANCE ICClock
I == INSTANCE ICIngress
IC == INSTANCE ICRules
T == INSTANCE ICSystemTasks
R == INSTANCE Rechain
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* One waiting buyer and two fully backed asks in price order. A owns
\* both P and Q. Wallet A alone can stage a shield in this fixture.
\* Use ordered time ranks. One rank beyond a boundary represents +1 ns.
Sec == 10
Born == 100
Due == Born+15*Sec
TTL == 30*Sec
Beneficiary(x) == IF x \in {"P","Q"} THEN "A" ELSE x
Same(x,y) == IF Fault="raw" THEN x=y ELSE Beneficiary(x)=Beneficiary(y)
Base == [first |-> "A", buyer |-> "B", level |-> 4, qty |-> 1, fok |-> FALSE,
         expires |-> 500, dispatch |-> 110, mark |-> 100, asks |-> <<50,50>>,
         bids |-> <<0,0>>, price |-> 100, size |-> 20, funded |-> TRUE]
Fok == [Base EXCEPT !.fok=TRUE]
Pool == [Base EXCEPT !.first="P"]
Blank == <<0,0,0>>
Owners == <<"venue","journal">>
Initial(p) ==
    [venue |-> [p |-> p, level |-> p.level, stamps |-> Blank, pending |-> {},
                intents |-> <<>>, first |-> "held", second |-> "held",
                result |-> "waiting", visits |-> 0, notice |-> 0, charges |-> 0,
                refunded |-> "none", paid |-> {}, fills |-> 0],
     journal |-> 0, ledgers |-> <<6,5,4,3,2>>]

\* Tiny integer lots use a price scale of 100. The two bids have limit 49.
\* Sum their individual ceilings. Value total ask quantity at the mark once.
Floor(q,p) == (q*p) \div 100
Ceil(q,p) == (q*p+99) \div 100
Exposure(p) ==
    LET bid == IF Fault="bid" THEN Ceil(p.bids[1]+p.bids[2],49)
               ELSE Ceil(p.bids[1],49)+Ceil(p.bids[2],49)
        ask == IF Fault="ask" THEN Floor(p.asks[1],p.mark)+Floor(p.asks[2],p.mark)
               ELSE Floor(p.asks[1]+p.asks[2],p.mark)
    IN bid+ask
Qualifies(d,a) ==
    LET p == d.p
        rest == Exposure(p)
        value == IF Fault="round" THEN Ceil(p.size,p.price) ELSE Floor(p.size,p.price)
        dev == IF p.price>p.mark THEN p.price-p.mark ELSE p.mark-p.price
        near == IF p.mark=0 THEN Fault="unpriced"
                ELSE IF Fault="proximity" THEN (100*dev) \div p.mark <= 2
                ELSE (10000*dev+p.mark-1) \div p.mark <= 200
    IN /\ a.kind \in {"limit","post"} \/ Fault="market"
       /\ a.raw="A" \/ (Fault="armPool" /\ Beneficiary(a.raw)="A")
       /\ d.level=4 \/ Fault="tier"
       /\ rest>0 \/ Fault="empty"
       /\ value*5>=rest \/ Fault="dust"
       /\ near

Park(d,a) ==
    LET n == Len(d.intents)+1
        intent == [at |-> a.at, m |-> a.m, raw |-> a.raw, kind |-> a.kind]
        stamps == IF Qualifies(d,a) THEN [d.stamps EXCEPT ![a.m]=a.at, ![3]=a.at]
                  ELSE d.stamps
    IN IF ~d.p.funded /\ Fault#"funding" THEN R!Refuse("funds")
       ELSE R!Accept([d EXCEPT !.intents=Append(@,intent), !.pending=@ \cup {n},
                                 !.stamps=stamps])

\* A landing clears stamps no newer than this intent, even on equal clocks.
\* A kill or cancel clears both entries unconditionally. No stack of old stamps.
Close(d,a) ==
    IF a.id \notin d.pending THEN R!Refuse("terminal")
    ELSE LET i == d.intents[a.id]
             keep(stamp) == IF a.op="land" THEN
                                IF Fault="newer" THEN FALSE
                                ELSE IF Fault="equalLand" THEN stamp>=i.at ELSE stamp>i.at
                            ELSE IF Fault="clear" THEN TRUE
                            ELSE Fault="killNewer" /\ stamp>i.at
             clear(stamp) == IF keep(stamp) THEN stamp ELSE 0
             next == IF i.raw#"A" /\ Fault#"rawClear" THEN d.stamps ELSE
                     [d.stamps EXCEPT ![i.m]=clear(@), ![3]=clear(@)]
         IN IF a.op="land" /\ ~(i.at<a.dispatch /\ a.dispatch<=a.at)
            THEN R!Refuse("not due")
            ELSE IF a.op="cancel" /\ (a.actor#Beneficiary(i.raw) \/
                     (i.kind#"post" /\ a.at<i.at+3*Sec)) THEN R!Refuse("locked")
            ELSE R!Accept([d EXCEPT !.stamps=next, !.pending=@ \ {a.id}])

Protected(d,slow,at) ==
    LET p == d.p
        raw == IF Fault="inherit" THEN Beneficiary(p.first) ELSE p.first
        stamp == d.stamps[IF slow /\ Fault#"scope" THEN 3 ELSE 1]
    IN /\ raw="A" /\ (d.level=4 \/ Fault="demotion") /\ stamp#0
       /\ slow \/ stamp>p.dispatch \/ (Fault="dispatch" /\ stamp=p.dispatch)
       /\ IF Fault="ttl" THEN at<stamp+TTL ELSE at<=stamp+TTL \/ Fault="late"

\* The first maker may be ineligible or a self-maker. The second maker C
\* is always unrelated. Every fill in these cases consumes exactly one lot.
\* A failed FOK leaves even a self-maker intact. Timeout kills FOK outright.
Match(d,slow,at) ==
    LET p == d.p
        excluded == (slow /\ p.first="amm" /\ Fault#"amm") \/ Protected(d,slow,at)
                      \/ (at>=p.expires /\ Fault#"expiry")
        self == Same(p.first,p.buyer)
        takeFirst == ~excluded /\ ~self
        timeoutKill == slow /\ p.fok /\ Fault#"fok"
        visits == IF timeoutKill THEN 0 ELSE IF takeFirst /\ p.qty=1 THEN 1 ELSE 2
        short == p.fok /\ p.qty=2 /\ ~takeFirst
        kill == timeoutKill \/ short
        cancel == self /\ (~excluded \/ Fault="priority") /\ (~kill \/ Fault="sideEffect")
        first == IF cancel THEN "cancelled" ELSE IF ~kill /\ takeFirst THEN "sold" ELSE d.first
        second == IF ~kill /\ (~takeFirst \/ p.qty=2) THEN "sold" ELSE d.second
        result == IF kill THEN "killed" ELSE IF slow THEN "fallback" ELSE "fresh"
        paid == IF kill THEN {} ELSE IF p.qty=2 THEN {p.first,"C"}
                ELSE IF takeFirst THEN {p.first} ELSE {"C"}
    IN [d EXCEPT !.result=result,!.first=first,!.second=second,
           !.visits=IF Fault="visits" /\ visits=2 THEN 1 ELSE visits,
           !.notice=IF cancel THEN 1 ELSE 0,
           !.refunded=IF ~cancel THEN "none"
                      ELSE IF Fault="recipient" THEN Beneficiary(p.first) ELSE p.first,
           !.paid=paid,!.fills=@+Cardinality(paid),
           !.charges=IF Fault="fee" /\ cancel THEN 2 ELSE Cardinality(paid)]

\* A pool-specific cancellation authenticates the wallet AND checks raw
\* custody after resolving the original staged handle 7 to public ID 17.
CancelPool(d,a) ==
    LET id == IF a.id=7 THEN 17 ELSE a.id
        auth == a.actor=Beneficiary(a.raw) \/ Fault="authority"
        same == a.raw=d.p.first \/ (Fault="sibling" /\ Same(a.raw,d.p.first))
    IN IF id#17 \/ a.raw \notin {"P","Q"} \/ ~auth \/ ~same \/ d.first#"held"
       THEN R!Refuse("denied")
       ELSE R!Accept([d EXCEPT !.first="cancelled",!.refunded=d.p.first])

Venue(d,a) ==
    CASE a.op="stage" -> Park(d,a)
      [] a.op \in {"kill","cancel","land"} -> Close(d,a)
      [] a.op="demote" -> R!Accept([d EXCEPT !.level=3])
      [] a.op="pool" -> CancelPool(d,a)
      [] d.result#"waiting" /\ Fault#"repeat" -> R!Refuse("terminal")
      [] a.op="fresh" ->
             IF (Born<d.p.dispatch \/ Fault="clock") /\ d.p.dispatch<=a.at THEN R!Accept(Match(d,FALSE,a.at))
             ELSE R!Refuse("dispatch")
      [] a.op \in {"timer","poll"} /\ (a.at>=Due \/ Fault="early") -> R!Accept(Match(d,TRUE,a.at))
      [] OTHER -> R!Refuse("early")
Reduce(owner,d,a) == IF owner="venue" THEN Venue(d,a) ELSE R!Accept(d+1)
Clean(c) == c
Turn(c,t,a,mode) ==
    LET out == R!Dispatch(c,Owners,a,Reduce,mode#"busy",FALSE)
        trap == mode="trap"
        done == ~trap \/ Fault="trap"
        task == a.op="timer"
        invoked == "timer" \in T!Eligible(t,{"timer"},a.at,TRUE,TRUE)
        timer == T!Finish(T!Enter(t,"timer"),T!New,c,out.state,{},done,TRUE,FALSE)
        response == I!Respond(I!Start(I!Receive(I!Entry(a.at+Sec),a.at),a.at),a.at,
                              IF trap THEN "rejected" ELSE "replied",out.kind)
        seen == IF mode="lost" THEN I!Forget(response) ELSE response
        next == CASE task -> IF invoked THEN timer.app ELSE c
                  [] a.op="fresh" -> IC!HandleResponse(c,out.state,Clean,TRUE,done,TRUE)
                  [] OTHER -> IC!Commit(c,out.state,done,TRUE)
        checks == CASE task -> timer.calls={} /\ (trap => timer.state.timer=0)
                    [] a.op="fresh" -> TRUE
                    [] mode="lost" -> seen.status="done" /\ seen.payload=""
                    [] OTHER -> seen.status=(IF trap THEN "rejected" ELSE "replied")
    IN [chain |-> next, task |-> IF task /\ invoked THEN timer.state ELSE t,
        ok |-> checks /\ R!Frame(c,Owners,a,out) /\ (trap => next=c)
                      /\ (out.kind#"commit" => next=c)]

\* Schedule assertions use a separate table of expected changes. No
\* expectation, trap selector or lost-reply flag enters a recorded action.
Book(result,first,second,visits) ==
    [result |-> result, first |-> first, second |-> second, visits |-> visits]
Wait == Book("waiting","held","held",0)
Cancelled == Book("waiting","cancelled","held",0)
Take(path) == Book(path,"sold","held",1)
Skip(path) == Book(path,"held","sold",2)
Self(path) == Book(path,"cancelled","sold",2)
Kill(n) == Book("killed","held","held",n)
One(t) == <<t,0,t>>
Two(t) == <<0,t,t>>
Action(op,at) == [op |-> op, at |-> at, actor |-> "A", raw |-> "A", m |-> 1,
                  id |-> 1, kind |-> "limit", dispatch |-> 0]
E(a,stamps,pending,book) ==
    [a |-> a, stamps |-> stamps, pending |-> pending, book |-> book, mode |-> "ok", commit |-> TRUE]
No(e) == [e EXCEPT !.commit=FALSE]
Mode(e,m) == [e EXCEPT !.mode=m, !.commit=m="lost"]
Stage(at,m,kind,raw,stamps,pending) ==
    E([Action("stage",at) EXCEPT !.kind=kind,!.raw=raw,!.m=m],stamps,pending,Wait)
Arm == Stage(111,1,"limit","A",One(111),{1})
Other == Stage(111,2,"limit","A",Two(111),{1})
Again == Stage(113,1,"limit","A",One(113),{1,2})
Finish(op,at,id,stamps,pending) ==
    E([Action(op,at) EXCEPT !.id=id,!.dispatch=112],stamps,pending,Wait)
Fresh(stamps,pending,book) == E(Action("fresh",155),stamps,pending,book)
Timer(stamps,pending,book) == E(Action("timer",Due),stamps,pending,book)
ByPool(at,actor,raw,id,book) ==
    E([Action("pool",at) EXCEPT !.actor=actor,!.raw=raw,!.id=id],Blank,{},book)
Case(name,p,path) == [name |-> name, p |-> p, path |-> path]
Admission(name,p,qualified) ==
    LET stamps == IF qualified THEN One(111) ELSE Blank
    IN Case(name,p,<<Stage(111,1,"limit","A",stamps,{1}),
                   Fresh(stamps,{1},IF qualified THEN Skip("fresh") ELSE Take("fresh"))>>)
Eligibility == {
    Admission("threshold",Base,TRUE),
    Admission("dust",[Base EXCEPT !.size=19],FALSE),
    Admission("lower",[Base EXCEPT !.price=98,!.size=21],TRUE),
    Admission("upper",[Base EXCEPT !.price=102],TRUE),
    Admission("low",[Base EXCEPT !.price=97,!.size=21],FALSE),
    Admission("high",[Base EXCEPT !.price=103],FALSE),
    Admission("truncate",[Base EXCEPT !.mark=101,!.price=104,!.size=21],FALSE),
    Admission("bid",[Base EXCEPT !.bids= <<1,1>>,!.asks= <<50,49>>],FALSE),
    Admission("ask",[Base EXCEPT !.mark=101,!.price=101],FALSE),
    Admission("unpriced",[Base EXCEPT !.mark=0,!.bids= <<1,1>>],FALSE),
    Admission("empty",[Base EXCEPT !.asks= <<0,0>>,!.first="P"],FALSE),
    Admission("level",[Base EXCEPT !.level=3],FALSE),
    Case("market",Base,<<Stage(111,1,"market","A",Blank,{1}),Fresh(Blank,{1},Take("fresh"))>>),
    Case("poolArm",Pool,<<Stage(111,1,"limit","P",Blank,{1}),Fresh(Blank,{1},Take("fresh"))>>),
    Case("unfunded",[Base EXCEPT !.funded=FALSE],<<No(E(Action("stage",111),Blank,{},Wait))>>)}
Life == {
    Case("land",Base,<<Arm,Finish("land",122,1,Blank,{}),Timer(Blank,{},Take("fallback"))>>),
    Case("newer",Base,<<Arm,Again,Finish("land",122,1,One(113),{2}),
                         Timer(One(113),{2},Skip("fallback"))>>),
    Case("tie",Base,<<Arm,Stage(111,1,"limit","A",One(111),{1,2}),
                      Finish("land",122,1,Blank,{2}),Timer(Blank,{2},Take("fallback"))>>),
    Case("kill",Base,<<Arm,Again,Finish("kill",122,1,Blank,{2}),
                        Timer(Blank,{2},Take("fallback"))>>),
    Case("poolKill",Base,<<Arm,Stage(113,1,"market","P",One(111),{1,2}),
                            Finish("kill",122,2,One(111),{1}),Timer(One(111),{1},Skip("fallback"))>>),
    Case("marketKill",Base,<<Arm,Stage(113,1,"market","A",One(111),{1,2}),
                              Finish("kill",122,2,Blank,{1}),Timer(Blank,{1},Take("fallback"))>>),
    Case("cancel",Base,<<Arm,No(Finish("cancel",140,1,One(111),{1})),Finish("cancel",141,1,Blank,{}),
                          Timer(Blank,{},Take("fallback"))>>),
    Case("post",Base,<<Stage(111,1,"post","A",One(111),{1}),Finish("cancel",112,1,Blank,{}),
                        Timer(Blank,{},Take("fallback"))>>),
    Case("markets",Base,<<Arm,Stage(113,2,"limit","A",<<111,113,113>>,{1,2}),
                          Finish("kill",122,2,<<111,0,0>>,{1}),Fresh(<<111,0,0>>,{1},Skip("fresh"))>>),
    Case("demote",Base,<<Arm,E(Action("demote",120),One(111),{1},Wait),Timer(One(111),{1},Take("fallback"))>>),
    Case("before",Base,<<Stage(109,1,"limit","A",One(109),{1}),Fresh(One(109),{1},Take("fresh"))>>),
    Case("equal",Base,<<Stage(110,1,"limit","A",One(110),{1}),Fresh(One(110),{1},Take("fresh"))>>),
    Case("ttl",Base,<<Arm,E(Action("fresh",411),One(111),{1},Skip("fresh"))>>),
    Case("past",Base,<<Arm,E(Action("fresh",412),One(111),{1},Take("fresh"))>>),
    Case("delayed",Base,<<Other,E(Action("timer",411),Two(111),{1},Skip("fallback"))>>),
    Case("tooLate",Base,<<Other,E(Action("timer",412),Two(111),{1},Take("fallback"))>>),
    Case("otherFresh",Base,<<Other,Fresh(Two(111),{1},Take("fresh"))>>),
    Case("otherTimeout",Base,<<Other,Timer(Two(111),{1},Skip("fallback"))>>)}
Identity == {
    Case("inherited",Pool,<<Arm,Timer(One(111),{1},Take("fallback"))>>),
    Case("selfWallet",[Base EXCEPT !.buyer="A"],<<Fresh(Blank,{},Self("fresh"))>>),
    Case("selfPool",[Pool EXCEPT !.buyer="A"],<<Timer(Blank,{},Self("fallback"))>>),
    Case("siblings",[Pool EXCEPT !.buyer="Q"],<<Fresh(Blank,{},Self("fresh"))>>),
    Case("poolTaker",[Base EXCEPT !.buyer="P"],<<Fresh(Blank,{},Self("fresh"))>>),
    Case("selfShield",[Base EXCEPT !.buyer="P"],<<Arm,Fresh(One(111),{1},Skip("fresh"))>>),
    Case("selfExpired",[Pool EXCEPT !.buyer="A",!.expires=155],<<Fresh(Blank,{},Skip("fresh"))>>),
    Case("alias",Pool,<<No(ByPool(110,"B","P",7,Wait)),No(ByPool(111,"A","Q",7,Wait)),
                        No(ByPool(112,"A","P",99,Wait)),ByPool(113,"A","P",7,Cancelled),
                        No(ByPool(114,"A","P",17,Cancelled))>>),
    Case("public",Pool,<<ByPool(110,"A","P",17,Cancelled)>>)}
Service == {
    Case("ammFresh",[Base EXCEPT !.first="amm"],<<Fresh(Blank,{},Take("fresh"))>>),
    Case("ammStall",[Base EXCEPT !.first="amm"],<<Timer(Blank,{},Skip("fallback"))>>),
    Case("age",Base,<<No(E(Action("poll",Due-1),Blank,{},Wait)),Timer(Blank,{},Take("fallback")),
                      No(E(Action("fresh",Due+1),Blank,{},Take("fallback")))>>),
    Case("dispatch",[Base EXCEPT !.dispatch=Born],<<No(Fresh(Blank,{},Wait)),Timer(Blank,{},Take("fallback"))>>),
    Case("short",[Fok EXCEPT !.buyer="P",!.qty=2],<<Fresh(Blank,{},Kill(2))>>),
    Case("selfFok",[Fok EXCEPT !.buyer="P"],<<Fresh(Blank,{},Self("fresh"))>>),
    Case("fokSkip",[Fok EXCEPT !.qty=2],<<Arm,Fresh(One(111),{1},Kill(2))>>),
    Case("fokFull",[Fok EXCEPT !.qty=2],<<Fresh(Blank,{},Book("fresh","sold","sold",2))>>),
    Case("fokTimeout",Fok,<<Timer(Blank,{},Kill(0)),No(E(Action("fresh",Due+1),Blank,{},Kill(0)))>>),
    Case("trap",Base,<<Other,Mode(Timer(Two(111),{1},Wait),"trap"),
                      No(E(Action("timer",Due+1),Two(111),{1},Wait)),
                      E(Action("poll",Due+2),Two(111),{1},Skip("fallback"))>>),
    Case("callback",Base,<<Arm,Mode(Fresh(One(111),{1},Wait),"trap"),
                           Timer(One(111),{1},Skip("fallback"))>>),
    Case("lost",Base,<<Mode(E(Action("poll",Due),Blank,{},Take("fallback")),"lost"),
                       No(E(Action("poll",Due+1),Blank,{},Take("fallback")))>>),
    Case("busy",Base,<<Mode(E(Action("stage",111),Blank,{},Wait),"busy"),Fresh(Blank,{},Take("fresh"))>>)}
Paths == Eligibility \cup Life \cup Identity \cup Service

Exact(c,n,e) ==
    LET v == n.memory.venue
        b == e.book
        sold == (IF b.first="sold" THEN {v.p.first} ELSE {}) \cup
                (IF b.second="sold" THEN {"C"} ELSE {})
        selfCancel == b.first="cancelled" /\ b.result#"waiting"
        returned == IF b.first="cancelled" THEN v.p.first ELSE "none"
        count == Cardinality(sold)
    IN /\ v.stamps=e.stamps /\ v.pending=e.pending
       /\ v.first=b.first /\ v.second=b.second /\ v.result=b.result /\ v.visits=b.visits
       /\ v.paid=sold /\ v.fills=count /\ v.charges=count
       /\ v.notice=(IF selfCancel THEN 1 ELSE 0) /\ v.refunded=returned
       /\ (\A raw \in sold : Beneficiary(raw)#Beneficiary(v.p.buyer))
       /\ (v.p.fok => count=0 \/ count=v.p.qty)
       /\ IF e.commit THEN Len(n.history)=Len(c.history)+1 ELSE n=c
       /\ n.memory.journal=Len(n.history) /\ n.memory.ledgers= <<6,5,4,3,2>>
Init ==
    \E k \in Paths : s=[course |-> k, pc |-> 0, clock |-> C!Start({"venue"},Born),
                           chain |-> R!Start(Initial(k.p)), task |-> T!SetTimer(T!New,Due).state, ok |-> TRUE]
Step ==
    /\ s.pc<Len(s.course.path)
    /\ LET e == s.course.path[s.pc+1]
           clock == IF e.a.at=C!Now(s.clock,"venue") THEN s.clock ELSE C!Advance(s.clock,"venue",e.a.at)
           a == [e.a EXCEPT !.at=C!Now(clock,"venue")]
           turn == Turn(s.chain,s.task,a,e.mode)
       IN s'=[s EXCEPT !.pc=@+1,!.clock=clock,!.chain=turn.chain,!.task=turn.task,
                       !.ok=@ /\ turn.ok /\ Exact(s.chain,turn.chain,e)
                            /\ R!Replays(Initial(s.course.p),Owners,Reduce,turn.chain)]
Next == Step \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
MakerProtectionSafety == s.ok
Done(k) == s.course.name=k /\ s.pc=Len(s.course.path)
NeverEligible == ~Done("threshold")
NeverBidCeil == ~Done("bid")
NeverAskFloor == ~Done("ask")
NeverBoundary == ~Done("ttl")
NeverPast == ~Done("past")
NeverNewer == ~Done("newer")
NeverEqual == ~Done("tie")
NeverClear == ~Done("kill")
NeverPoolClear == ~Done("poolKill")
NeverMarketClear == ~Done("marketKill")
NeverCancel == ~Done("cancel")
NeverFresh == ~Done("otherFresh")
NeverFallback == ~Done("otherTimeout")
NeverDelayed == ~Done("delayed")
NeverTooLate == ~Done("tooLate")
NeverPool == ~Done("inherited")
NeverSibling == ~Done("siblings")
NeverProtectedSelf == ~Done("selfShield")
NeverAuthority == ~Done("alias")
NeverFokReject == ~Done("short")
NeverFokSelf == ~Done("selfFok")
NeverFokFill == ~Done("fokFull")
NeverStallKill == ~Done("fokTimeout")
NeverTrap == ~Done("trap")
NeverLost == ~Done("lost")
=============================================================================
