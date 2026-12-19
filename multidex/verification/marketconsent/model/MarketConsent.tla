------------------------- MODULE MarketConsent -------------------------
EXTENDS Integers, Sequences
IC == INSTANCE ICRules
I == INSTANCE ICIngress
C == INSTANCE ICClock
R == INSTANCE Rechain

CONSTANT Fault
VARIABLE s
Owners == <<"venue">>
Actor == "exchange"

\* One active test market, ICP/ckUSDC. Quantity is in whole ICP lots,
\* price in E8 ticks, cash and fees in six-decimal ckUSDC atoms.
\* Slip is selected in whole percentage points for these finite inputs.
\* Divide before multiplying to keep TLC arithmetic within signed 32 bits.
Mark == 1000000000
Cap(buy,m,slip) ==
    LET drift == (m \div 100)*slip + ((m%100)*slip + IF Fault = "rounding" THEN 0 ELSE 99) \div 100
    IN IF buy THEN m+drift ELSE m-drift
GrossCeiling(q,p) == q*(p \div 100) + (q*(p%100)+99) \div 100
QuoteHold(b) ==
    LET g == GrossCeiling(b.qty,b.bound)
    IN IF ~b.buy THEN 0 ELSE g + (g+999) \div 1000

Terms(buy,m,slip,bound) ==
    [kind |-> "marketFok1",key |-> 77,asset |-> "ICP",conversion |-> 1,
     qty |-> 2,buy |-> buy,review |-> [epoch |-> 1,id |-> 7,mark |-> m],
     slip |-> slip,bound |-> bound,due |-> 215]
Bid == Terms(TRUE,Mark,20,1200000000)
Ask == Terms(FALSE,Mark,20,800000000)
Empty == [Bid EXCEPT !.key=0]
Publication(m) ==
    [epoch |-> 1,id |-> 7,mark |-> m,source |-> 1,dispatch |-> 19,
     observed |-> 20,applied |-> 21,conversion |-> 1]
Later(m) == [Publication(m) EXCEPT !.id=8,!.dispatch=201,!.observed=202,!.applied=203]
Quote(p) == [price |-> p,own |-> FALSE,due |-> 216]
Book(x,y) == <<Quote(x),Quote(y)>>

\* The authenticated owner has one tested market key. Independent makers
\* each offer one lot. Their aggregate assets include their reserves.
\* A pre-existing payout and a reserved exit slot cannot fund any stage.
Initial(cash) ==
    [venue |-> [terms |-> Empty,status |-> "empty",at |-> 0,submitted |-> 0,
        cash |-> cash,base |-> 2,heldCash |-> 0,heldBase |-> 0,payout |-> 0,
        makerCash |-> 60000000,makerBase |-> 2,fees |-> 0,prints |-> <<>>],
     exits |-> [outstanding |-> 501000,reservedSlots |-> 1]]
Fresh(p,t) ==
    /\ p.source=1 \/ Fault = "fallback"
    /\ p.conversion=1 \/ Fault = "unmapped"
    /\ p.mark>0 /\ p.id>0
    /\ 0<p.dispatch /\ p.dispatch<=p.observed /\ p.observed<=p.applied
    /\ p.applied<=t \/ Fault = "future"
    /\ t<=p.observed+180 \/ Fault = "stale"
BoundToReview(b,p) ==
    /\ b.review.epoch=p.epoch /\ b.conversion=p.conversion
    /\ b.review.id=p.id \/ Fault = "round"
    /\ b.review.mark=p.mark \/ Fault = "mark"
    /\ b.bound=Cap(b.buy,b.review.mark,b.slip) \/ Fault = "bound"
    /\ b.bound>0
Admit(d,a) ==
    LET b == a.b
        cash == QuoteHold(b)
        base == IF b.buy THEN 0 ELSE b.qty
        thin == cash>d.cash \/ base>d.base
    IN IF d.status#"empty" THEN
           IF b=d.terms \/ Fault = "conflict" THEN R!Refuse("replay") ELSE R!Refuse("conflict")
       ELSE IF b.qty<=0 \/ b.kind#"marketFok1" \/ b.asset#"ICP"
              \/ (b.slip \notin 1..25 /\ Fault # "range") THEN R!Refuse("invalid")
       ELSE IF ~Fresh(a.p,a.t) THEN R!Refuse("unpriced")
       ELSE IF ~BoundToReview(b,a.p) THEN R!Refuse("review")
       ELSE IF a.t>=b.due \/ (b.due>a.t+15 /\ Fault # "window") THEN R!Refuse("window")
       ELSE IF b.buy /\ a.book[1].price=0 THEN R!Refuse("emptyBook")
       ELSE IF Fault = "limit" /\ b.slip>5 THEN R!Refuse("limit")
       ELSE IF thin /\ Fault # "resize" THEN R!Refuse("funds")
       ELSE LET signed == IF thin THEN [b EXCEPT !.qty=1] ELSE b
                n == QuoteHold(signed)
            IN R!Accept([d EXCEPT !.terms=signed,!.status="waiting",!.submitted=a.t,
                     !.heldCash=n,!.cash=@-n,!.heldBase=base,!.base=@-base])

Refund(d,t,status) ==
    [d EXCEPT !.cash=@+d.heldCash,!.heldCash=0,!.base=@+d.heldBase,!.heldBase=0,
              !.status=status,!.at=t]
Eligible(q,t,b,bound) ==
    /\ q.price>0 /\ (~q.own \/ Fault = "self") /\ (t<q.due \/ Fault = "maker")
    /\ IF b.buy THEN q.price<=bound ELSE q.price>=bound
Settle(d,a) ==
    LET b == d.terms
        bound == IF Fault = "widen" THEN Cap(b.buy,a.p.mark,b.slip)
                 ELSE IF Fault = "touch" THEN Cap(b.buy,a.book[1].price,b.slip)
                 ELSE b.bound
        hit(i) == Eligible(a.book[i],a.t,b,bound)
        count == IF hit(1) /\ hit(2) THEN 2
                 ELSE IF Fault = "partial" /\ hit(1) THEN 1 ELSE 0
        printed == [i \in 1..count |-> a.book[i].price]
        gross(i) == IF i<=count THEN printed[i] \div 100 ELSE 0
        amount == gross(1)+gross(2)
        maker == gross(1) \div 2000 + gross(2) \div 2000
        taker == gross(1) \div 1000 + gross(2) \div 1000
        delta == IF b.buy THEN -count ELSE count
        paid == IF b.buy THEN amount ELSE -amount
    IN IF count=0 THEN R!Accept(Refund(d,a.t,"killed"))
       ELSE R!Accept([Refund(d,a.t,"filled") EXCEPT
          !.cash=@-paid-taker,!.base=@-delta,!.makerCash=@+paid-maker,
          !.makerBase=@+delta,!.prints=printed,!.fees=maker+taker])

Resolve(d,a) ==
    LET b == d.terms
    IN IF d.status#"waiting" THEN R!Refuse("terminal")
       ELSE IF a.t>=b.due /\ Fault # "deadline" THEN R!Accept(Refund(d,a.t,"expired"))
       ELSE IF a.pause THEN R!Accept(Refund(d,a.t,"paused"))
       ELSE IF a.p.epoch#b.review.epoch /\ Fault # "epoch" THEN R!Accept(Refund(d,a.t,"rotated"))
       ELSE IF a.op="cancel" THEN
           IF a.t<d.submitted+3 \/ (a.active>d.submitted /\ Fault # "commitment")
           THEN R!Refuse("committed") ELSE R!Accept(Refund(d,a.t,"cancelled"))
       ELSE IF ~Fresh(a.p,a.t) \/ (a.p.dispatch<=d.submitted /\ Fault # "dispatch")
            THEN R!Refuse("wait")
       ELSE Settle(d,a)

Reduce(owner,d,a) ==
    IF a.op="market" THEN Admit(d,a)
    ELSE IF a.op="withdraw" THEN
        IF a.amount>d.cash /\ Fault # "held" THEN R!Refuse("insufficient")
        ELSE R!Accept([d EXCEPT !.cash=@-a.amount,!.payout=@+a.amount])
    ELSE Resolve(d,a)

\* Scenarios carry independent return codes and effects. Only 'a', never
\* the oracle, can enter the private journal. Timing advances between turns.
Command(op,t,b,p,book) ==
    [op |-> op,t |-> t,b |-> b,p |-> p,book |-> book,amount |-> 0,pause |-> FALSE,active |-> 0]
Step(a,result) == [a |-> a,result |-> result,mode |-> "ok",hold |-> 0,
                   gross |-> 0,taker |-> 0,maker |-> 0]
Send(b,answer) == Step(Command("market",200,b,Publication(b.review.mark),
                               Book(Mark,Mark)),answer)
Buy == [Send(Bid,"waiting") EXCEPT !.hold=24024000]
Sell == Send(Ask,"waiting")
Release(p,x,y,status) == Step(Command("service",204,Empty,p,Book(x,y)),status)
Win(x,g,t,m) == [x EXCEPT !.gross=g,!.taker=t,!.maker=m]
BuyFill == Win(Release(Later(1020000000),Mark,1200000000,"filled"),22000000,22000,11000)
SellFill == Win(Release(Later(980000000),Mark,800000000,"filled"),18000000,18000,9000)
KillBuy == Release(Later(1020000000),Mark,1200000001,"killed")
KillSell == Release(Later(980000000),Mark,799999999,"killed")
Cancel(t,active,status) ==
    [Step(Command("cancel",t,Empty,Publication(Mark),Book(0,0)),status) EXCEPT !.a.active=active]
Lock(n,result) == [Step(Command("withdraw",201,Empty,Publication(Mark),Book(0,0)),result)
                       EXCEPT !.a.amount=n]
Retry(b,result) == [Send(b,result) EXCEPT !.a.t=216,!.a.p.epoch=2]
Stopped(x,mode) == [x EXCEPT !.mode=mode,!.result=mode]
Track(name,path) == [name |-> name,cash |-> 27000000,path |-> path]
Paths == {
    Track("buy",<<Buy,BuyFill,Retry(Bid,"replay")>>),
    Track("fixed",<<Buy,[BuyFill EXCEPT !.a.p=Later(980000000)]>>),
    Track("sell",<<Sell,SellFill,Retry(Ask,"replay")>>),
    Track("over",<<Buy,KillBuy,Retry(Bid,"replay")>>),
    Track("under",<<Sell,KillSell>>),
    Track("ask13",<<[Buy EXCEPT !.a.book=Book(1300000000,1300000000)],
                    Release(Later(Mark),1300000000,1300000000,"killed")>>),
    Track("bid7",<<[Sell EXCEPT !.a.book=Book(700000000,700000000)],
                    Release(Later(Mark),700000000,700000000,"killed")>>),
    Track("empty",<<[Send(Bid,"emptyBook") EXCEPT !.a.book=Book(0,0)]>>),
    Track("short",<<Buy,Release(Later(Mark),Mark,0,"killed")>>),
    Track("self",<<Sell,[Release(Later(Mark),Mark,Mark,"killed") EXCEPT !.a.book[2].own=TRUE]>>),
    Track("dueMaker",<<Buy,[Release(Later(Mark),Mark,Mark,"killed") EXCEPT !.a.book[1].due=204]>>),
    Track("age",<<[Send(Bid,"unpriced") EXCEPT !.a.p.observed=19],Buy>>),
    Track("changed",<<[Send(Bid,"review") EXCEPT !.a.p.id=8],
                    [Send(Bid,"review") EXCEPT !.a.p.mark=Mark+1],Buy>>),
    Track("unmapped",<<[Send(Bid,"unpriced") EXCEPT !.a.p.conversion=0,!.a.b.conversion=0]>>),
    Track("fallback",<<[Send(Ask,"unpriced") EXCEPT !.a.p.source=2],
                       Sell,[SellFill EXCEPT !.a.p.source=2,!.result="wait"],SellFill>>),
    Track("window",<<Send([Bid EXCEPT !.due=200],"window"),Send([Bid EXCEPT !.due=216],"window")>>),
    Track("newBound",<<Send([Bid EXCEPT !.bound=@+1],"review"),
                         Send([Ask EXCEPT !.bound=@-1],"review"),Sell>>),
    Track("range",<<Send(Terms(TRUE,Mark,0,Mark),"invalid"),
                  Send(Terms(FALSE,Mark,26,740000000),"invalid"),
                  [Send(Terms(TRUE,Mark,25,1250000000),"waiting") EXCEPT !.hold=25025000]>>),
    Track("one",<<Send(Terms(FALSE,Mark,1,990000000),"waiting")>>),
    Track("tickBuy",<<[Send(Terms(TRUE,Mark+1,20,1200000002),"waiting") EXCEPT !.hold=24024002]>>),
    Track("tickSell",<<Send(Terms(FALSE,Mark+1,20,800000000),"waiting")>>),
    [Track("funds",<<Send(Bid,"funds"),Sell>>) EXCEPT !.cash=24023999],
    Track("wait",<<Buy,[Release(Later(Mark),Mark,Mark,"wait") EXCEPT !.a.p.dispatch=200],
                      [Release(Later(Mark),Mark,Mark,"wait") EXCEPT !.a.p.applied=205],
                      BuyFill>>),
    Track("expired",<<Sell,[SellFill EXCEPT !.a.t=215,!.result="expired"],
                            [SellFill EXCEPT !.a.t=216,!.result="terminal"]>>),
    Track("epoch",<<Buy,[BuyFill EXCEPT !.a.p.epoch=2,!.result="rotated"]>>),
    Track("pause",<<Buy,[BuyFill EXCEPT !.a.pause=TRUE,!.result="paused"]>>),
    Track("cancel",<<Buy,Cancel(202,0,"committed"),Cancel(203,201,"committed"),
                         Cancel(204,0,"cancelled")>>),
    Track("exit",<<Buy,Lock(2976001,"insufficient"),Lock(2976000,"locked"),
                       [Release(Publication(Mark),Mark,Mark,"expired") EXCEPT !.a.t=215]>>),
    Track("payout",<<Buy,Lock(2976000,"locked"),BuyFill>>),
    Track("conflict",<<Buy,BuyFill,Retry([Bid EXCEPT !.slip=21],"conflict")>>),
    Track("trap",<<Stopped(Buy,"trap"),Buy,Stopped(BuyFill,"trap"),BuyFill>>),
    Track("busy",<<Stopped(Buy,"busy"),Buy,Stopped(KillBuy,"busy"),KillBuy>>)
}
Genesis == Initial(s.test.cash)
D == s.chain.memory.venue
Now == C!Now(s.clock,Actor)
Init == \E test \in Paths : s=[test |-> test,cursor |-> 0,ok |-> TRUE,
    clock |-> C!Start({Actor},200),chain |-> R!Start(Initial(test.cash))]

Expected(x) ==
    LET a == x.a
        r == x.result
        lots == IF a.b.buy THEN 0 ELSE 2
    IN CASE r="waiting" -> [D EXCEPT !.status=r,!.terms=a.b,!.submitted=a.t,
             !.cash=@-x.hold,!.heldCash=x.hold,!.base=@-lots,!.heldBase=lots]
         [] r="locked" -> [D EXCEPT !.cash=0,!.payout=2976000]
         [] r \in {"expired","rotated","paused","cancelled","killed"} ->
              [D EXCEPT !.status=r,!.at=a.t,!.heldCash=0,!.heldBase=0,
                        !.cash=s.test.cash-D.payout,!.base=2]
         [] r="filled" ->
            LET buy == D.terms.buy
            IN [D EXCEPT !.status=r,!.at=a.t,!.base=IF buy THEN 4 ELSE 0,
                   !.cash=s.test.cash-D.payout+(IF buy THEN -x.gross ELSE x.gross)-x.taker,
                   !.makerBase=IF buy THEN 0 ELSE 4,
                   !.makerCash=60000000+(IF buy THEN x.gross ELSE -x.gross)-x.maker,
                   !.heldBase=0,!.heldCash=0,!.fees=x.maker+x.taker,
                   !.prints= <<a.book[1].price,a.book[2].price>>]
         [] OTHER -> D

Receipt(v) == [status |-> v.status,terms |-> v.terms,submitted |-> v.submitted,at |-> v.at,
               prints |-> v.prints]
Turn(op) ==
    /\ s.cursor<Len(s.test.path)
    /\ LET x == s.test.path[s.cursor+1]
           a == x.a
           clock == IF Now=a.t THEN s.clock ELSE C!Advance(s.clock,Actor,a.t)
           t == C!Now(clock,Actor)
           ingress == I!Start(I!Receive(I!Entry(250),t),t)
           plan == R!Dispatch(s.chain,Owners,a,Reduce,x.mode#"busy",FALSE)
           trap == x.mode="trap"
           next == IC!Commit(s.chain,plan.state,~trap \/ Fault = "trap",TRUE)
           vd == next.memory.venue
           code == IF trap THEN "trap" ELSE IF plan.kind="busy" THEN "busy"
                   ELSE IF plan.kind="refusal" THEN plan.reason
                   ELSE IF op="withdraw" THEN "locked" ELSE vd.status
           reply == I!Respond(ingress,t,IF trap THEN "rejected" ELSE "replied",
                              [code |-> code,receipt |-> IF code="replay" THEN Receipt(vd) ELSE ""])
           wanted == Expected(x)
           entries == IF wanted=D THEN s.chain.history ELSE Append(s.chain.history,a)
       IN /\ a.op=op
          /\ s'=[s EXCEPT !.cursor=@+1,!.chain=next,!.clock=clock,
              !.ok=@ /\ reply.payload.code=x.result /\ vd=wanted /\ next.history=entries
                    /\ (code="replay" => reply.payload.receipt=Receipt(D))
                    /\ R!Frame(s.chain,Owners,a,plan) /\ I!Forget(reply).status="done"]
Submit == Turn("market")
Service == Turn("service")
Withdraw == Turn("withdraw")
CancelStage == Turn("cancel")
Next == Submit \/ Service \/ Withdraw \/ CancelStage \/ UNCHANGED s
Spec == Init /\ [][Next]_s

MarketConsentSafety ==
    /\ s.ok /\ s.chain.memory.exits=Genesis.exits
    /\ R!Replays(Genesis,Owners,Reduce,s.chain)
    /\ D.cash>=0 /\ D.base>=0 /\ D.makerCash>=0 /\ D.makerBase>=0
    /\ D.cash+D.heldCash+D.payout+D.makerCash+D.fees=s.test.cash+60000000
    /\ D.base+D.heldBase+D.makerBase=4
    /\ (D.status="waiting" <=> D.heldCash+D.heldBase>0)
    /\ IF D.status="filled" THEN
          /\ Len(D.prints)=D.terms.qty
          /\ D.submitted<D.at /\ D.at<D.terms.due
          /\ \A i \in DOMAIN D.prints :
                IF D.terms.buy THEN D.prints[i]<=D.terms.bound ELSE D.prints[i]>=D.terms.bound
       ELSE D.prints= <<>> /\ D.fees=0

Complete(k) == s.test.name=k /\ s.cursor=Len(s.test.path)
NeverBuy == ~Complete("buy")
NeverFixed == ~Complete("fixed")
NeverSell == ~Complete("sell")
NeverOver == ~Complete("over")
NeverUnder == ~Complete("under")
NeverAsk13 == ~Complete("ask13")
NeverBid7 == ~Complete("bid7")
NeverEmpty == ~Complete("empty")
NeverShort == ~Complete("short")
NeverSelf == ~Complete("self")
NeverDueMaker == ~Complete("dueMaker")
NeverAge == ~Complete("age")
NeverChanged == ~Complete("changed")
NeverUnmapped == ~Complete("unmapped")
NeverFallback == ~Complete("fallback")
NeverWindow == ~Complete("window")
NeverNewBound == ~Complete("newBound")
NeverRange == ~Complete("range")
NeverOne == ~Complete("one")
NeverTickBuy == ~Complete("tickBuy")
NeverTickSell == ~Complete("tickSell")
NeverFunds == ~Complete("funds")
NeverWait == ~Complete("wait")
NeverExpired == ~Complete("expired")
NeverEpoch == ~Complete("epoch")
NeverPause == ~Complete("pause")
NeverCancel == ~Complete("cancel")
NeverExit == ~Complete("exit")
NeverPayout == ~Complete("payout")
NeverConflict == ~Complete("conflict")
NeverTrap == ~Complete("trap")
NeverBusy == ~Complete("busy")
=======================================================================
