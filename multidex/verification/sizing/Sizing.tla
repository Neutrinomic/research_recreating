------------------------------ MODULE Sizing ------------------------------
EXTENDS Naturals, Sequences
IC == INSTANCE ICRules
I == INSTANCE ICIngress
C == INSTANCE ICClock
R == INSTANCE Rechain
CONSTANT Fault
VARIABLE s
vars == <<s>>
Owners == <<"venue","reserve","maker">>
Cases == {"ties","prices","sourcePlateau","targetPlateau","feeSell","feeBuy","feeSplit","fees",
          "trimLater","ownBid","ownAsk","ownFirst","expired","unfunded","limits","askLimit","dustSell",
          "dustBuy","noBid","noAsk","abs","ratio","fraction","fallback","deadline"}
\* Quantities are positive atoms. Prices are quote atoms per 100 base
\* atoms. Within each side, lower id means earlier acceptance.
M(id,q,p) == [id |-> id,q |-> q,p |-> p,until |-> 5,own |-> FALSE,funded |-> TRUE]
Mine(id,q,p) == [M(id,q,p) EXCEPT !.own=TRUE]
Books(b,a) == [bids |-> b,asks |-> a]
Book(k) ==
    CASE k="ties" -> Books(<<M(2,2,200),M(1,2,200)>>,<<M(2,3,100),M(1,3,100)>>)
      [] k="prices" -> Books(<<M(1,3,100),M(2,2,200)>>,<<M(1,3,200),M(2,3,100)>>)
      [] k="sourcePlateau" -> Books(<<M(1,5,50)>>,<<M(1,1,200)>>)
      [] k="targetPlateau" -> Books(<<M(1,2,100)>>,<<M(1,5,75)>>)
      [] k="feeSell" -> Books(<<M(1,1,100000)>>,<<M(2,1,50000),M(1,1,50000)>>)
      [] k="feeBuy" -> Books(<<M(1,1,100100)>>,<<M(1,2,50000)>>)
      [] k="feeSplit" -> Books(<<M(1,1,99900),M(2,1,99800)>>,<<M(1,1,199600)>>)
      [] k="fees" -> Books(<<M(1,2,249900)>>,<<M(2,3,120000),M(1,1,100000)>>)
      [] k="trimLater" -> Books(<<M(2,4,125),M(1,1,300)>>,<<M(1,1,400),M(2,1,500)>>)
      [] k="ownBid" -> Books(<<M(3,2,190),Mine(2,1,200),M(1,1,300)>>,<<M(1,5,100)>>)
      [] k="ownAsk" -> Books(<<M(1,2,200)>>,<<M(3,2,130),Mine(2,1,120),M(1,1,100)>>)
      [] k="ownFirst" -> Books(<<M(1,2,200)>>,<<Mine(1,1,100),M(2,3,100)>>)
      [] k="expired" -> Books(<<[Mine(1,2,500) EXCEPT !.until=2],M(2,1,300)>>,
                              <<[M(1,3,100) EXCEPT !.until=2],M(2,1,200)>>)
      [] k="unfunded" -> Books(<<[M(1,2,500) EXCEPT !.funded=FALSE],M(2,1,200)>>,
                               <<[M(1,3,100) EXCEPT !.funded=FALSE],M(2,2,200)>>)
      [] k="limits" -> Books(<<M(1,1,100),M(2,3,99)>>,<<M(1,3,100)>>)
      [] k="askLimit" -> Books(<<M(1,3,100)>>,<<M(1,1,100),M(2,2,101)>>)
      [] k="dustSell" -> Books(<<M(1,2,50)>>,<<M(1,1,100)>>)
      [] k="dustBuy" -> Books(<<M(1,1,100)>>,<<M(1,1,200)>>)
      [] k="noBid" -> Books(<<>>,<<M(1,2,100)>>)
      [] k="noAsk" -> Books(<<M(1,2,100)>>,<<>>)
      [] OTHER -> Books(<<M(1,3,100)>>,<<M(1,1,100),M(2,1,200)>>)
Terms(k) ==
    [key |-> 7, peer |-> 8,
     requested |-> CASE k="dustSell" -> 1 [] k \in {"ties","prices"} -> 2
                   [] k \in {"abs","ratio","fallback","deadline"} -> 3
                   [] k="fraction" -> 4 [] OTHER -> 5,
     floor |-> IF k="limits" THEN 100 ELSE 1, cap |-> IF k="askLimit" THEN 100 ELSE 300000,
     absolute |-> IF k="abs" THEN 3 ELSE 1,
     minimum |-> CASE k="ratio" -> 2 [] k \in {"fallback","fraction"} -> 3 [] OTHER -> 1,
     until |-> IF k="deadline" THEN 2 ELSE 5]

\* Candidate walk. Build ordered executable prefixes. Reaching one's own
\* eligible maker keeps the prefix and bars every later maker.
First(a,b,sell) ==
    IF a.p=b.p THEN IF Fault = "fifo" THEN a.id>b.id ELSE a.id<b.id
    ELSE IF sell # (Fault = "price") THEN a.p>b.p ELSE a.p<b.p
RECURSIVE Rank(_,_)
Rank(rows,sell) ==
    IF rows= <<>> THEN <<>> ELSE
    LET i == CHOOSE j \in DOMAIN rows : \A k \in DOMAIN rows :
                                      j=k \/ First(rows[j],rows[k],sell)
        m == rows[i]
        tail == Rank(SelectSeq(rows,LAMBDA r: r.id#m.id),sell)
    IN IF m.own THEN IF Fault = "skipOwn" THEN tail ELSE <<>>
       ELSE <<m>> \o tail
Queue(rows,t,sell,now) ==
    LET selected == SelectSeq(rows,LAMBDA m:
        (m.funded \/ Fault = "funds") /\ (now<m.until \/ Fault = "expiry")
        /\ (IF sell THEN m.p>=t.floor \/ Fault = "floor" ELSE m.p<=t.cap \/ Fault = "cap"))
    IN IF Fault = "discard" /\ \E i \in DOMAIN selected : selected[i].own THEN <<>>
       ELSE Rank(selected,sell)
Empty == [qty |-> 0,gross |-> 0,taker |-> 0,maker |-> 0,vault |-> 0,byId |-> <<0,0,0>>]
Gross(q,p) == (q*p+(IF Fault = "ceil" THEN 99 ELSE 0)) \div 100
Net(g) == g - (IF Fault = "noSellFee" THEN 0 ELSE g \div 1000)
Debit(g) == g + (IF Fault = "noBuyFee" THEN 0 ELSE g \div 1000)
Add(x,m,q) ==
    LET g == Gross(q,m.p)
        maker == g \div 2000
        taker == g \div 1000
    IN [x EXCEPT !.qty=@+q,!.gross=@+g,!.byId[m.id]=q,
        !.taker=IF Fault = "sum" THEN (x.gross+g) \div 1000 ELSE @+taker,
        !.maker=IF Fault = "maker" THEN 0 ELSE @+maker,
        !.vault=@+(maker+taker) \div 2]
Smaller(a,b) == IF a<b THEN a ELSE b
\* floor(g*1001/1000) <= b iff 1001*g < 1000*(b+1).
MaxBuy(b,p) ==
    LET g == ((b+1)*1000-1) \div 1001
    IN IF Fault = "roundDown" THEN (g*100) \div p ELSE ((g+1)*100-1) \div p
\* ceil(g*999/1000) >= need iff 999*g > 1000*(need-1).
MinSell(need,p) ==
    LET g == (((need-1)*1000) \div 999)+1
    IN (g*100+p-1) \div p
RECURSIVE Walk(_,_,_,_)
Walk(rows,mode,left,x) ==
    IF rows= <<>> \/ left=0 THEN x ELSE
    LET m == Head(rows)
        full == Gross(m.q,m.p)
        q == CASE mode="source" -> Smaller(left,m.q)
                [] mode="buy" -> IF Debit(full)<=left THEN m.q ELSE MaxBuy(left,m.p)
                [] OTHER -> IF Net(full)>left \/ (Net(full)=left /\ Fault # "plateau")
                            THEN MinSell(left,m.p) ELSE m.q
        g == Gross(q,m.p)
        used == CASE mode="source" -> q [] mode="buy" -> Debit(g) [] OTHER -> Net(g)
        next == Add(x,m,q)
    IN IF q=0 \/ g=0 THEN x
       ELSE IF used>=left \/ q<m.q THEN next ELSE Walk(Tail(rows),mode,left-used,next)
Pair(x,y) == [sell |-> x,buy |-> y]
NoPair == Pair(Empty,Empty)
Choose(b,t,now) ==
    LET bids == Queue(b.bids,t,TRUE,now)
        asks == Queue(b.asks,t,FALSE,now)
        max == Walk(bids,"source",IF Fault = "oversell" THEN 10 ELSE t.requested,Empty)
        cash == max.gross-(IF Fault = "noSellFee" THEN 0 ELSE max.taker)
                +(IF Fault = "subsidy" THEN 1 ELSE 0)
        buy == Walk(asks,"buy",cash,Empty)
        need == buy.gross+buy.taker
        sale == IF Fault = "untrimmed" THEN max ELSE Walk(bids,"trim",need,Empty)
    IN IF buy.qty=0 THEN IF Fault = "oneLeg" THEN Pair(max,Empty) ELSE NoPair
       ELSE Pair(sale,buy)
Meets(p,t) ==
    LET sold == p.sell.qty
        got == p.buy.qty
        extra == IF Fault = "subsidy" THEN 1 ELSE 0
    IN IF Fault = "oneLeg" /\ got=0 THEN sold>0 ELSE
       /\ sold>0 /\ got>0
       /\ (got>=t.absolute \/ Fault = "absolute")
       /\ (got*t.requested>=t.minimum*sold \/ Fault = "ratio")
       /\ p.sell.gross+extra>=p.sell.taker+p.buy.gross+p.buy.taker
SelectPlan(b,t,now) ==
    LET pair == Choose(b,t,now)
    IN IF Fault = "fallback" /\ ~Meets(pair,t)
       THEN Choose(b,[t EXCEPT !.requested=1],now) ELSE pair

\* Independent finite oracle. For each desired prefix size, compute a
\* slot's prior depth directly by summing better price/time rows in raw
\* storage order. No sorting, inverse, walk or fee routine is shared.
RECURSIVE Total(_)
Total(xs) == IF xs= <<>> THEN 0 ELSE Head(xs)+Total(Tail(xs))
Reference(rows,n,t,sell,now) ==
    LET ids == DOMAIN rows
        live(i) == rows[i].until>now /\ rows[i].funded
                 /\ (IF sell THEN rows[i].p>=t.floor ELSE rows[i].p<=t.cap)
        earlier(j,i) == IF rows[j].p=rows[i].p THEN rows[j].id<rows[i].id
                         ELSE IF sell THEN rows[j].p>rows[i].p ELSE rows[j].p<rows[i].p
        ahead(i) == Total([j \in ids |-> IF live(j) /\ earlier(j,i) THEN rows[j].q ELSE 0])
        qs == [i \in ids |-> IF ~live(i) \/ n<=ahead(i) THEN 0 ELSE
               IF n>=ahead(i)+rows[i].q THEN rows[i].q ELSE n-ahead(i)]
        gs == [i \in ids |-> (qs[i]*rows[i].p) \div 100]
        mf == [i \in ids |-> gs[i] \div 2000]
        tf == [i \in ids |-> gs[i] \div 1000]
        pool == [i \in ids |-> (mf[i]+tf[i]) \div 2]
        size(k) == Total([i \in ids |-> IF rows[i].id=k THEN qs[i] ELSE 0])
    IN IF Total(qs)#n \/ (\E i \in ids : qs[i]>0 /\ (rows[i].own \/ gs[i]=0))
       THEN Empty
       ELSE [qty |-> n,gross |-> Total(gs),taker |-> Total(tf),maker |-> Total(mf),
             vault |-> Total(pool),byId |-> <<size(1),size(2),size(3)>>]
Candidates(b,t,now) ==
    LET bids == {Reference(b.bids,n,t,TRUE,now) : n \in 1..t.requested}
        asks == {Reference(b.asks,n,t,FALSE,now) : n \in 1..Total([m \in DOMAIN b.asks |-> b.asks[m].q])}
    IN {p \in bids \X asks : p[1].qty>0 /\ p[2].qty>0
                /\ p[1].gross>=p[1].taker+p[2].gross+p[2].taker}
Best(ps) ==
    IF ps={} THEN NoPair ELSE
    LET top == CHOOSE p \in ps : \A v \in ps :
          p[2].qty>v[2].qty \/ (p[2].qty=v[2].qty /\ p[1].qty<=v[1].qty)
    IN Pair(top[1],top[2])
Accept(p,t) ==
    p.sell.qty>0 /\ p.buy.qty>0 /\ p.buy.qty>=t.absolute
    /\ p.buy.qty*t.requested>=t.minimum*p.sell.qty

InitMemory(k) ==
    [venue |-> [book |-> Book(k),cash |-> 5000,hold |-> 2000,locked |-> 300,
                source |-> 10,target |-> 0,bidCash |-> 50000,askCash |-> 0,
                bidSource |-> 0,askTarget |-> 10,vault |-> 0,treasury |-> 0,
                posted |-> NoPair,status |-> "new"],
     maker |-> 0,reserve |-> [calls |-> 0,cash |-> 57300,source |-> 10,target |-> 10]]
Post(d,p) ==
    LET x == p.sell
        y == p.buy
        pools == x.vault+y.vault
    IN [d EXCEPT !.posted=p,!.status="paid",!.source=@-x.qty,!.target=@+y.qty,
        !.cash=@+x.gross-x.taker-y.gross-y.taker,
        !.bidCash=@-x.gross-x.maker,!.bidSource=@+x.qty,
        !.askCash=@+y.gross-y.maker,!.askTarget=@-y.qty,
        !.vault=@+pools,!.treasury=@+x.maker+x.taker+y.maker+y.taker-pools]
Reduce(owner,d,a) ==
    CASE owner="reserve" -> R!Accept(IF Fault = "call" THEN [d EXCEPT !.calls=@+1] ELSE d)
    [] owner="maker" -> R!Accept(d)
    [] a.at>=a.t.until -> R!Refuse("expired")
    [] OTHER -> LET p == SelectPlan(d.book,a.t,a.at)
                IN R!Accept(IF Meets(p,a.t) THEN Post(d,p) ELSE [d EXCEPT !.status="killed"])
Init ==
    \E k \in Cases : s=[k |-> k,c |-> R!Start(InitMemory(k)),mode |-> "",ok |-> TRUE,
              clock |-> C!Start({"venue"},1), msg |-> I!Receive(I!Entry(10),1)]
Submit ==
    /\ s.mode="" /\ I!CanStart(s.msg,2)
    /\ \E mode \in {"normal","trap"} :
       /\ mode="normal" \/ s.k \in {"ties","fallback"}
       /\ LET clock == C!Advance(s.clock,"venue",2)
              now == C!Now(clock,"venue")
              a == [at |-> now,t |-> Terms(s.k)]
              trap == mode="trap"
              r == R!Dispatch(s.c,Owners,a,Reduce,TRUE,FALSE)
              c == IC!Commit(s.c,r.state,~trap \/ Fault = "trap",TRUE)
              code == IF trap THEN "rejected" ELSE "replied"
              reply == I!Respond(I!Start(s.msg,now),now,code,r.kind)
          IN s'=[s EXCEPT !.mode=mode,!.clock=clock,!.msg=reply,!.c=c,
                         !.ok=R!Frame(s.c,Owners,a,r) /\ (r.kind="commit")=C!Live(clock,"venue",a.t.until)]
Next == Submit \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

SizingSafety ==
    LET init == InitMemory(s.k)
        t == Terms(s.k)
        v == s.c.memory.venue
        reserve == s.c.memory.reserve
        now == C!Now(s.clock,"venue")
        best == Best(Candidates(init.venue.book,t,now))
        accepted == Accept(best,t)
    IN /\ s.ok
       /\ R!Replays(init,Owners,Reduce,s.c)
       /\ IF s.mode#"normal" \/ now>=t.until THEN s.c=R!Start(init)
          ELSE /\ SelectPlan(init.venue.book,t,now)=best
               /\ s.c.history= <<[at |-> now,t |-> t]>>
               /\ IF ~accepted THEN v=[init.venue EXCEPT !.status="killed"]
                  ELSE /\ v.status="paid" /\ v.posted=best
                       /\ v.source+best.sell.qty=10 /\ v.target=best.buy.qty
                       /\ v.bidSource=best.sell.qty /\ v.askTarget+best.buy.qty=10
                       /\ v.bidCash+best.sell.gross+best.sell.maker=50000
                       /\ v.askCash+best.buy.maker=best.buy.gross
                       /\ v.vault=best.sell.vault+best.buy.vault
                       /\ v.treasury+v.vault=best.buy.maker+best.buy.taker+best.sell.maker+best.sell.taker
       /\ v.source+v.bidSource=reserve.source /\ v.target+v.askTarget=reserve.target
       /\ v.cash+v.hold+v.locked+v.bidCash+v.askCash+v.vault+v.treasury=reserve.cash
       /\ v.cash>=5000 /\ v.hold=2000 /\ v.locked=300 /\ reserve.calls=0

Paid(k,x,y) == s.mode="normal" /\ s.k=k /\ s.c.memory.venue.status="paid"
               /\ s.c.memory.venue.posted.sell.qty=x /\ s.c.memory.venue.posted.buy.qty=y
Killed(k) == s.k=k /\ s.c.memory.venue.status="killed"
NeverTies == ~Paid("ties",2,4)
NeverPrice == ~Paid("prices",2,3)
NeverTrim == ~Paid("sourcePlateau",4,1)
NeverLargest == ~Paid("targetPlateau",2,3)
NeverSellFee == ~Paid("feeSell",1,1)
NeverBuyFee == ~Paid("feeBuy",1,1)
NeverSplit == ~Paid("feeSplit",2,1)
NeverPool == ~Paid("fees",2,4)
NeverSecond == ~Paid("trimLater",2,1)
NeverOwnBid == ~Paid("ownBid",1,3)
NeverOwnAsk == ~Paid("ownAsk",1,1)
NeverOwnFirst == ~Killed("ownFirst")
NeverExpired == ~Paid("expired",1,1)
NeverUnfunded == ~Paid("unfunded",1,1)
NeverLimit == ~Paid("limits",1,1)
NeverAskLimit == ~Paid("askLimit",1,1)
NeverDustSell == ~Killed("dustSell")
NeverDustBuy == ~Killed("dustBuy")
NeverNoBid == ~Killed("noBid")
NeverNoAsk == ~Killed("noAsk")
NeverAbsolute == ~Killed("abs")
NeverEquality == ~Paid("ratio",3,2)
NeverFraction == ~Killed("fraction")
NeverFallback == ~(Killed("fallback") /\
    (\E p \in Candidates(Book(s.k),Terms(s.k),2) : p[1].qty=1 /\ p[2].qty=1 /\ Accept(Pair(p[1],p[2]),Terms(s.k))))
NeverDeadline == ~(s.k="deadline" /\ s.mode="normal" /\ s.c.memory.venue.status="new")
NeverTrap == ~(s.k="ties" /\ s.mode="trap")
NeverKilledTrap == ~(s.k="fallback" /\ s.mode="trap")
=============================================================================
