----------------------------- MODULE Breaker ------------------------------
EXTENDS Naturals, Sequences
C == INSTANCE ICClock
IC == INSTANCE ICRules
R == INSTANCE Rechain
CONSTANT Fault
VARIABLE s
vars == <<s>>
Owners == <<"oracle">>

\* One market. Prices are milli-USD, times are IC seconds. A primary
\* price of zero represents failure of the independent quality gate.
Mark(p,o,d,t,src) == [price |-> p, observed |-> o, dispatched |-> d, applied |-> t, source |-> src]
Hold(p,f,l) == [price |-> p, first |-> f, latest |-> l]
Clear == Hold(0,0,0)
Alarm(b,t) == [bps |-> b, at |-> t]
Quiet == Alarm(0,0)
State(m,h,w,r) == [mark |-> m, pending |-> h, alarm |-> w, result |-> r]
Anchor(p,r,m) == [price |-> p, received |-> r, minute |-> m]
None == Anchor(0,0,0)
Event(t,d,o,p,a) == [at |-> t, dispatch |-> d, sample |-> o, price |-> p, anchor |-> a]

Diff(x,y) == IF x>=y THEN x-y ELSE y-x
Within(x,y,n) == Diff(x,y)*10000 <= y*n
AnchorTime(a) ==
    IF (a.minute=0 /\ Fault # "unknownMinute") \/
       (a.received<a.minute /\ Fault # "futureMinute") \/ Fault = "receipt"
    THEN a.received ELSE a.minute
Fresh(a,t) ==
    LET u == AnchorTime(a)
    IN a.price>0 /\ a.received<=t /\
       (IF Fault = "shortAge" THEN t<u+180 ELSE t<=u+180 \/ Fault = "oldAnchor")
Warn(w,e) ==
    IF e.price=0 \/ ~Fresh(e.anchor,e.at) THEN w ELSE
    LET a == e.anchor.price
        gap == Diff(e.price,a)*10000
        b == (gap+(IF Fault = "floorAlarm" THEN 0 ELSE a-1)) \div a
    IN IF b>300 \/ (Fault = "equalAlarm" /\ b=300) THEN Alarm(b,e.at) ELSE Quiet

Judge(x,e,p,o,src) ==
    LET h == x.pending
        b == x.mark.price
        w == Warn(x.alarm,e)
        accepted == State(Mark(p,IF Fault = "restamp" THEN e.at ELSE o,e.dispatch,e.at,src),Clear,w,src)
        wait(v) == State(x.mark,v,w,"pending")
        first == wait(Hold(p,o,o))
        small == Within(p,b,250)
        close == Within(p,h.price,50)
        same == (p>b)=(h.price>b)
    IN IF o<=h.latest /\ Fault # "fence" THEN [x EXCEPT !.result="fenced"]
       ELSE IF (b=0 /\ Fault # "genesis") \/ (src="fallback" /\ Fault = "noFallbackBreaker")
               \/ (IF Fault = "small" THEN Diff(p,b)*10000 < b*250 ELSE small) THEN accepted
       ELSE IF h.price=0 \/ (o>h.first+300 /\ Fault # "longTTL") \/
               (o=h.first+300 /\ Fault = "shortTTL") THEN first
       ELSE IF close /\ ~(Fault = "close" /\ Diff(p,h.price)*10000=h.price*50)
       THEN IF (IF Fault = "wall" THEN e.at ELSE o)>=h.first+(IF Fault = "early" THEN 29 ELSE 30)
            THEN IF Fault = "original" THEN [accepted EXCEPT !.mark.price=h.price] ELSE accepted
            ELSE wait(Hold(IF Fault = "earlyPrice" THEN p ELSE h.price,
                           IF Fault = "earlyClock" THEN o ELSE h.first,
                           IF Fault = "earlyFence" THEN h.latest ELSE o))
       ELSE wait(Hold(p,IF (same /\ Fault # "same") \/ Fault = "flip" THEN h.first ELSE o,o))

Decide(x,e) ==
    LET a == e.anchor
        u == AnchorTime(a)
        prior == IF Fault = "applied" THEN x.mark.applied ELSE x.mark.dispatched
        good == e.price>0
    IN IF (e.dispatch<=prior /\ Fault # "dispatch") \/ (e.sample<=x.mark.observed /\ Fault # "sample")
       THEN [x EXCEPT !.result="stale"]
       ELSE IF good /\ ~(Fault = "bypass" /\ Fresh(a,e.at) /\ ~Within(e.price,x.mark.price,250))
       THEN Judge(x,e,e.price,e.sample,"primary")
       ELSE IF ~Fresh(a,e.at) THEN [x EXCEPT !.result="weak"]
       ELSE IF u<=x.mark.observed /\ Fault # "rewind" THEN [x EXCEPT !.result="old"]
       ELSE Judge(x,e,a.price,IF Fault = "sampleAnchor" THEN e.sample ELSE u,"fallback")
Reduce(owner,x,e) == R!Accept(Decide(x,e))

\* Expected images are literal examples, independent of Decide. All
\* histories except genesis start at an installed mark observed at 60.
Base == Mark(100000,60,59,61,"primary")
Blank == Mark(0,0,0,0,"none")
Initial(k) == [oracle |-> State(IF k="genesis" THEN Blank ELSE Base,Clear,Quiet,"initial")]
Row(e,x) == [event |-> e, expected |-> x, trap |-> FALSE]
P(t,p) == Event(t,t-1,t,p,None)
Weak(t,a) == Event(t,t-8,t-7,0,a)
Wait(e,v,f,l) == Row(e,State(Base,Hold(v,f,l),Quiet,"pending"))
Apply(e,p,o,d,t,src) == Row(e,State(Mark(p,o,d,t,src),Clear,Quiet,src))
Normal(t,p) == Apply(P(t,p),p,t,t-1,t,"primary")
First == Wait(P(120,103000),103000,120,120)
Later == Wait(P(149,103100),103000,120,149)
Frozen(e,r) == Row(e,State(Base,Clear,Quiet,r))
Fenced(e,p,f,l) == Row(e,State(Base,Hold(p,f,l),Quiet,"fenced"))
A == Anchor(101000,130,120)
Usd == Anchor(100000,100,60)
Warning == Alarm(301,120)
Raised == Row(Event(120,119,120,103001,Usd),State(Base,Hold(103001,120,120),Warning,"pending"))
Cases == {"genesis","normal","jump","gap","ttl","restart","replace","flip","early",
          "fence","stale","anchor","age","expired","future","unknown","old","fallback",
          "shared","pending","alarm","warn","cleared","trap","older"}
Trace(k) ==
    CASE k="genesis" -> <<Normal(80,105000)>>
      [] k="normal" -> <<First,Normal(121,102500)>>
      [] k="jump" -> <<First,Wait(P(149,103000),103000,120,149),Normal(150,103100)>>
      [] k="gap" -> <<First,Normal(150,103515)>>
      [] k="ttl" -> <<First,Normal(420,103000)>>
      [] k="restart" -> <<First,Wait(P(421,103000),103000,421,421)>>
      [] k="replace" -> <<First,Wait(Weak(189,Anchor(106000,181,180)),106000,120,180),
                          Fenced(Weak(190,Anchor(106000,181,180)),106000,120,180),
                          Normal(191,106100)>>
      [] k="flip" -> <<First,Wait(P(180,97000),97000,180,180),
                       Wait(P(209,97000),97000,180,209),Normal(210,96900)>>
      [] k="early" -> <<First,Wait(Event(154,148,149,103100,None),103000,120,149)>>
      [] k="fence" -> <<First,Later,
                         Fenced(Event(151,147,148,99000,None),103000,120,149),
                         Fenced(Event(152,148,149,106000,None),103000,120,149)>>
      [] k="stale" -> <<Frozen(Event(62,59,62,101000,None),"stale"),
                         Frozen(Event(67,60,60,0,Anchor(101000,63,61)),"stale")>>
      [] k="older" ->
            LET previous == Mark(100000,66,62,68,"primary")
                held == State(previous,Clear,Quiet,"stale")
            IN <<Row(Event(68,62,66,100000,None),State(previous,Clear,Quiet,"primary")),
                 Row(Event(69,63,65,101000,None),held),
                 Row(Event(70,61,68,101000,None),held),
                 Apply(Event(71,67,69,101000,None),101000,69,67,71,"primary")>>
      [] k="anchor" -> <<Apply(Weak(139,A),101000,120,131,139,"fallback")>>
      [] k="age" -> <<Apply(Weak(300,A),101000,120,292,300,"fallback")>>
      [] k="expired" -> <<Frozen(Weak(301,A),"weak"),Frozen(Weak(310,None),"weak")>>
      [] k="future" -> <<Apply(Weak(139,Anchor(101000,130,180)),101000,130,131,139,"fallback")>>
      [] k="unknown" -> <<Apply(Weak(139,Anchor(101000,130,0)),101000,130,131,139,"fallback")>>
      [] k="old" -> <<Frozen(Weak(139,Anchor(101000,130,60)),"old"),
                       Frozen(Weak(145,Anchor(101000,144,59)),"old")>>
      [] k="fallback" -> <<Wait(Weak(139,Anchor(103000,130,120)),103000,120,120),
                           Apply(Weak(199,Anchor(103100,190,180)),103100,180,191,199,"fallback")>>
      [] k="shared" -> <<First,Apply(Weak(199,Anchor(103100,190,180)),103100,180,191,199,"fallback")>>
      [] k="pending" -> <<Row(Event(133,131,132,103000,A),State(Base,Hold(103000,132,132),Quiet,"pending"))>>
      [] k="alarm" -> <<Row(Event(120,119,120,103000,Usd),State(Base,Hold(103000,120,120),Quiet,"pending"))>>
      [] k="warn" -> <<Raised,Row(P(150,103100),State(Mark(103100,150,149,150,"primary"),Clear,Warning,"primary"))>>
      [] k="cleared" -> <<Raised,Apply(Event(130,129,130,101000,Usd),101000,130,129,130,"primary")>>
      [] k="trap" -> <<First,[Row(P(150,103100),First.expected) EXCEPT !.trap=TRUE],Normal(151,103100)>>

\* Independent boundary table for a 103 proposal over a 100 mark.
\* A normal move ends at 102.500. Confirmation ends at 103.515.
\* A fallback with unknown pricing minute takes its receipt time.
Grid == [age : {1,29,30,300,301}, px : {96000,97500,102500,102501,103000,103515,103516},
         src : {"primary","fallback"}]
Boundary(g) ==
    LET p == g.px
        o == 120+g.age
        e == IF g.src="primary" THEN P(o,p) ELSE Weak(o+9,Anchor(p,o,0))
        changed == Apply(e,p,o,e.dispatch,e.at,g.src)
    IN IF p \in {97500,102500} THEN changed
       ELSE IF g.age=301 \/ p=96000 THEN Wait(e,p,o,o)
       ELSE IF p=103516 THEN Wait(e,p,120,o)
       ELSE IF g.age \in {1,29} THEN Wait(e,103000,120,o)
       ELSE changed
History(k,g) == IF k="grid" THEN <<First,Boundary(g)>> ELSE Trace(k)
Init ==
    \E k \in Cases \cup {"grid"} :
       \E g \in (IF k="grid" THEN Grid ELSE {[px |-> 0,age |-> 0,src |-> "none"]}) :
          s=[k |-> k,g |-> g,i |-> 0,c |-> R!Start(Initial(k)),clock |-> C!Start({"oracle"},61),ok |-> TRUE]
Observe ==
    /\ s.i < Len(History(s.k,s.g))
    /\ LET row == History(s.k,s.g)[s.i+1]
           clock == C!Advance(s.clock,"oracle",row.event.at)
           e == [row.event EXCEPT !.at=C!Now(clock,"oracle")]
           r == R!Dispatch(s.c,Owners,e,Reduce,TRUE,FALSE)
           c == IC!Commit(s.c,r.state,~row.trap \/ Fault = "trap",TRUE)
           old == s.c.memory.oracle.mark
           new == c.memory.oracle.mark
       IN s'=[s EXCEPT !.c=c,!.clock=clock,!.i=@+1,
                 !.ok=R!Frame(s.c,Owners,e,r) /\ e.dispatch<=e.sample /\ e.sample<=e.at
                       /\ e.anchor.received<=e.at /\ (row.trap => c=s.c)
                       /\ (new#old => (new.observed>old.observed /\ new.dispatched>old.dispatched
                                       /\ new.applied=e.at /\ new.dispatched=e.dispatch /\ new.price>0))]
Next == Observe \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

BreakerSafety ==
    LET x == s.c.memory.oracle
        prefix == SubSeq(History(s.k,s.g),1,s.i)
        durable == SelectSeq(prefix,LAMBDA r: ~r.trap)
        expect == IF s.i=0 THEN Initial(s.k).oracle ELSE prefix[s.i].expected
    IN /\ s.ok /\ x=expect
       /\ s.c.history=[i \in DOMAIN durable |-> durable[i].event]
       /\ R!Replays(Initial(s.k),Owners,Reduce,s.c)
       /\ x.mark.observed<=x.mark.applied /\ x.mark.dispatched<=x.mark.applied
       /\ x.mark.applied<=C!Now(s.clock,"oracle")
       /\ IF x.pending=Clear THEN TRUE ELSE
          x.mark.observed<x.pending.first /\ x.pending.first<=x.pending.latest
          /\ x.pending.latest<=C!Now(s.clock,"oracle")

At(k,i,r) == s.k=k /\ s.i=i /\ s.c.memory.oracle.result=r
NeverBoot == ~At("genesis",1,"primary")
NeverNormal == ~At("normal",2,"primary")
NeverConfirmed == ~At("jump",3,"primary")
NeverBand == ~At("gap",2,"primary")
NeverTTL == ~At("ttl",2,"primary")
NeverRestart == ~At("restart",2,"pending")
NeverReplacement == ~At("replace",4,"primary")
NeverRepeated == ~At("replace",3,"fenced")
NeverFlip == ~At("flip",4,"primary")
NeverTooEarly == ~At("early",2,"pending")
NeverFenced == ~At("fence",4,"fenced")
NeverStale == ~At("stale",2,"stale")
NeverOverlap == ~At("older",4,"primary")
NeverGrid == ~(At("grid",2,"fallback") /\ s.g.px=103515 /\ s.g.age=300)
NeverAnchor == ~At("anchor",1,"fallback")
NeverLimit == ~At("age",1,"fallback")
NeverExpired == ~At("expired",1,"weak")
NeverFuture == ~At("future",1,"fallback")
NeverUnknown == ~At("unknown",1,"fallback")
NeverOld == ~At("old",2,"old")
NeverFallback == ~At("fallback",2,"fallback")
NeverShared == ~At("shared",2,"fallback")
NeverPending == ~At("pending",1,"pending")
NeverAlarmEdge == ~At("alarm",1,"pending")
NeverWarning == ~At("warn",2,"primary")
NeverReset == ~At("cleared",2,"primary")
NeverTrap == ~At("trap",2,"pending")
NeverRetry == ~At("trap",3,"primary")
=============================================================================
