----------------------------- MODULE LendingCash -----------------------------
EXTENDS Integers, Sequences
IC == INSTANCE ICRules
I == INSTANCE ICIngress
R == INSTANCE Rechain
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* One fungible LP supply, only ckUSDC inventory. No loan, income or loss.
\* Use ten model atoms per whole unit so TLC products fit a signed 32-bit Int.
U == 10
People == {1,2}
Owners == <<"venue","reserve","maker">>
Sum(x) == x[1]+x[2]
Min(a,b) == IF a<b THEN a ELSE b
Original(h,t,v) == IF t=0 THEN v ELSE (((9*v) \div 10)*(t+U)) \div (h+U)
Fair(h,t,v) == IF t=0 THEN v ELSE Min(Original(h,t,v),(v*t) \div h)
\* floor(249*x*h/(250*t)) without overflowing TLC.
Net(p,t) == (p-((p+249) \div 250)) \div t
Quote(p,t) == (249*(p \div 250)+(((p%250)*249) \div 250)) \div t
Blank == [who |-> 0,key |-> 0,op |-> "",value |-> 0,minLP |-> 0,minCash |-> 0]
Cmd(w,k,op,n) == [who |-> w,key |-> k,op |-> op,value |-> n,minLP |-> 0,minCash |-> 0]
Stage(w,n) == Cmd(w,1,"stage",n)
\* Trusted timestamps are relative to acceptance. A fresh publication and
\* a breaker's pending jump both pertain to the BTC admission market.
Finish(w,mode) == Cmd(w,1,mode,CASE mode="expired" -> 300
                              [] mode="early" -> 2
                              [] mode="cancel" -> 3
                              [] OTHER -> 4)
Burn(w,k,n) == Cmd(w,k,"burn",n)
Seed == Stage(1,1000*U)
Price == Finish(1,"fresh")
Pause == Cmd(0,0,"pause",0)
Empty == [request |-> Blank,status |-> "empty",paid |-> 0]
Row(a,status,n) == [request |-> a,status |-> status,paid |-> n]
Initial(cash) ==
    [venue |-> [wallet |-> <<1000*U,cash>>,held |-> <<40,30>>,lock |-> <<5,1>>,
                pools |-> <<500,90>>,pending |-> <<Blank,Blank>>,lp |-> <<0,0>>,
                h |-> 0,t |-> 0,treasury |-> 0,done |-> <<>>,paused |-> FALSE],
     maker |-> 0,reserve |-> 7,ledgers |-> <<11,12,13,14,15>>]
Find(d,w,k) ==
    LET js == {i \in DOMAIN d.done : d.done[i].request.key=k
                             /\ d.done[i].request.who=w}
    IN IF js={} THEN Empty ELSE d.done[CHOOSE i \in js : TRUE]
Rights(d) == (IF d.lp[1]>0 THEN 1 ELSE 0)+(IF d.lp[2]>0 THEN 1 ELSE 0)
          + (IF d.pending[1]#Blank THEN 2 ELSE 0)+(IF d.pending[2]#Blank THEN 2 ELSE 0)
\* A new stage needs a decision plus a full exit. Other writers see a shorter
\* journal. Legacy 1024 and any segregated collateral exits are already held.
Available(c) == s.room-Len(c.history)
Admit(c,a) ==
    LET d == c.memory.venue
    IN CASE a.op="stage" -> Available(c)>=Rights(d)+(IF Fault = "capacity" THEN 2 ELSE 3)
         [] a.op="burn" -> Available(c)>Rights(d) \/ a.value=d.lp[a.who]
         [] a.op="pause" -> Available(c)>Rights(d)
         [] OTHER -> TRUE
Decide(d,a) ==
    LET w == a.who
        n == a.value
        p == d.pending[w]
        r == Find(d,w,a.key)
        complete(v,row) == R!Accept([v EXCEPT !.done=Append(@,row)])
        clear == [d EXCEPT !.pending[w]=Blank]
        refund(status) == complete([clear EXCEPT !.wallet[w]=@+p.value],Row(p,status,0))
    IN IF r#Empty /\ Fault # "replay" THEN
           R!Refuse(IF r.request=a \/ Fault = "conflict" THEN "prior" ELSE "conflict")
       ELSE IF a.op="stage" THEN
          IF d.paused /\ Fault # "paused" THEN R!Refuse("paused")
          ELSE IF p#Blank THEN R!Refuse(IF a=p THEN "pending" ELSE "conflict")
          ELSE IF n<=0 \/ n>d.wallet[w]+(IF Fault = "locked" THEN d.lock[w] ELSE 0)
              THEN R!Refuse("balance")
          ELSE R!Accept([d EXCEPT !.wallet[w]=@-n, !.pending[w]=a])
       ELSE IF a.op="burn" /\ p.key=a.key /\ Fault # "pending" THEN R!Refuse("conflict")
       ELSE IF a.op="burn" THEN
          IF d.paused /\ Fault = "exit" THEN R!Refuse("paused")
          ELSE IF n<=0 \/ n>(IF Fault = "ownership" THEN d.t ELSE d.lp[w]) THEN R!Refuse("balance")
          ELSE IF d.lp[w]-n=1 /\ Fault # "dust" THEN R!Refuse("dust")
          ELSE LET pay == IF Fault = "fee" THEN (n*d.h) \div d.t ELSE Net(n*d.h,d.t)
                   last == n=d.t
               IN IF pay=0 /\ Fault # "basket" THEN R!Refuse("zero")
                  ELSE IF pay<a.minCash /\ Fault # "burnQuote" THEN R!Refuse("quote")
                  ELSE complete([d EXCEPT !.wallet[w]=@+pay, !.lp[w]=@-n, !.t=@-n,
                         !.h=IF last THEN 0 ELSE @-pay,
                         !.treasury=IF last /\ Fault # "residual" THEN @+d.h-pay ELSE @],
                         Row(a,"burned",pay))
       ELSE IF p=Blank \/ p.key#a.key THEN R!Refuse("missing")
       ELSE IF a.value>=300 /\ Fault # "expiry" THEN refund("expired")
       ELSE IF a.op \in {"early","cancel"} /\ (a.value>=3 \/ Fault = "early") THEN refund("cancelled")
       ELSE IF a.op="early" THEN R!Refuse("guard")
       ELSE IF a.op="sameDispatch" /\ Fault # "dispatch" THEN R!Refuse("pending")
       ELSE IF a.op="jump" /\ Fault # "jump" THEN R!Refuse("pending")
       ELSE IF d.paused /\ Fault # "late" THEN refund("paused")
       ELSE IF d.t=0 /\ p.value<1000*U /\ Fault # "first" THEN refund("minimum")
       ELSE IF p.value<10*U /\ d.wallet[w]#0 /\ Fault # "minimum" THEN refund("minimum")
       ELSE LET v == p.value
                minted == IF Fault = "dilution" THEN Original(d.h,d.t,v)
                          ELSE IF Fault = "discount" THEN v
                          ELSE Fair(d.h,d.t,v)
            IN IF minted=0 THEN refund("zero")
               ELSE IF d.lp[w]+minted=1 /\ Fault # "tiny" THEN refund("dust")
               ELSE IF p.minLP>minted /\ Fault # "mintQuote" THEN refund("quote")
               ELSE IF p.minCash>Net(minted*(d.h+v),d.t+minted) /\ Fault # "cashQuote"
                    THEN refund("quote")
               ELSE complete([clear EXCEPT !.h=@+v, !.t=@+minted, !.lp[w]=@+minted],
                             Row(p,"minted",minted))
Reduce(owner,d,a) ==
    CASE owner="venue" ->
        IF a=Pause THEN R!Accept([d EXCEPT !.paused=TRUE])
        ELSE IF a.who \notin People THEN R!Refuse("owner")
        ELSE Decide(d,a)
      [] owner="maker" /\ Fault = "peer" -> R!Accept(d+1)
      [] OTHER -> R!Accept(d)
Apply(c,a,trap) ==
    LET result == R!Dispatch(c,Owners,a,Reduce,Admit(c,a),FALSE)
        n == IC!Commit(c,result.state,~trap \/ Fault = "trap",TRUE)
        answer == IF trap THEN "trap" ELSE IF result.kind="refusal" THEN result.reason
                  ELSE result.kind
        x == I!Receive(I!Entry(100),0)
        lost == I!Forget(I!Respond(I!Start(x,1),2,
                     IF trap THEN "rejected" ELSE "replied",answer))
    IN [chain |-> n,reply |-> answer,
        receipt |-> IF answer="prior" THEN Find(n.memory.venue,a.who,a.key) ELSE Empty,
        ok |-> R!Frame(c,Owners,a,result) /\ lost.status="done" /\ I!Receive(lost,3)=lost]

\* A path contains its expected business responses. Check the exact accepted
\* delta against these fixtures independently of the production-shaped reducer.
Step(a,status,q) == [a |-> a,status |-> status,q |-> q]
St(a) == Step(a,"stage",0)
No(a,msg) == Step(a,"no",msg)
Mint(w,q) == Step(Finish(w,"fresh"),"minted",q)
Pay(w,k,n,q) == Step(Burn(w,k,n),"burned",q)
Stop == Step(Pause,"pause",0)
Pool == <<St(Seed),Mint(1,10000)>>
Later == <<St(Stage(2,100)),Mint(2,90)>>
Case(id,cash,room,steps) == [id |-> id,cash |-> cash,room |-> room,steps |-> steps]
Plans == {
    Case("first",99,10,<<St(Stage(2,99)),Step(Finish(2,"fresh"),"minimum",0)>>),
    Case("low",100,10,Pool \o <<St(Stage(2,99)),Step(Finish(2,"fresh"),"minimum",0)>>),
    Case("all",99,10,Pool \o <<St(Stage(2,99)),Mint(2,89)>>),
    Case("tiny",2,10,Pool \o <<St(Stage(2,2)),Step(Finish(2,"fresh"),"dust",0)>>),
    Case("zero",1,10,Pool \o <<St(Stage(2,1)),Step(Finish(2,"fresh"),"zero",0)>>),
    Case("gap",100,10,Pool \o <<Pay(1,2,9990,9950),St(Stage(2,100)),Mint(2,20)>>),
    Case("owner",100,10,Pool \o <<No(Burn(2,2,200),"balance"),No(Stage(2,101),"balance"),
         No(Stage(0,100),"owner"),No(Burn(1,2,1),"zero"),No(Burn(1,2,9999),"dust")>>),
    Case("price",100,10,<<St(Seed),No(Finish(1,"sameDispatch"),"pending"),
         No(Finish(1,"jump"),"pending"),Mint(1,10000)>>),
    Case("expire",100,10,<<St(Seed),Step(Finish(1,"expired"),"expired",0)>>),
    Case("cancel",100,10,<<St(Seed),No(Finish(1,"early"),"guard"),
          Step(Finish(1,"cancel"),"cancelled",0)>>),
    Case("pause",100,10,Pool \o <<St(Stage(2,100)),Stop,Step(Finish(2,"fresh"),"paused",0),
         No(Cmd(2,2,"stage",3),"paused"),Pay(1,2,10000,9960)>>),
    Case("capacity",100,2,<<No(Seed,"busy")>>),
    Case("tail",100,6,Pool \o Later \o <<No(Burn(1,2,5000),"busy")>>),
    Case("split",100,10,Pool \o <<Pay(1,2,5000,4980),Pay(1,3,5000,4999)>>),
    Case("lost",100,10,Pool \o <<No(Seed,"prior"),No(Stage(1,9999),"conflict"),
         Pay(1,2,10000,9960),No(Burn(1,2,10000),"prior")>>),
    Case("stageTrap",100,10,<<No(Seed,"trap")>> \o Pool),
    Case("mintTrap",100,10,<<St(Seed),No(Price,"trap"),Mint(1,10000)>>),
    Case("exitTrap",100,10,Pool \o <<No(Burn(1,2,10000),"trap"),Pay(1,2,10000,9960)>>),
    Case("parallel",100,10,<<St(Seed),St(Stage(2,100)),Step(Finish(2,"fresh"),"minimum",0),Mint(1,10000)>>),
    Case("ordinary",100,10,Pool \o Later \o <<Stop>>),
    Case("depart",100,10,Pool \o <<St(Stage(2,100)),Pay(1,2,10000,9960),
         Step(Finish(2,"fresh"),"minimum",0)>>),
    Case("collision",100,10,<<St(Seed),No(Seed,"pending"),No(Stage(1,9999),"conflict"),
         No(Burn(1,1,1),"conflict"),Mint(1,10000)>>),
    Case("lateMint",100,10,Pool \o <<St([Stage(2,100) EXCEPT !.minLP=91]),
        Step(Finish(2,"fresh"),"quote",0)>>),
    Case("lateCash",100,10,Pool \o <<St([Stage(2,100) EXCEPT !.minCash=90]),
        Step(Finish(2,"fresh"),"quote",0)>>),
    Case("lateBurn",100,10,Pool \o <<No([Burn(1,2,10000) EXCEPT !.minCash=9961],"quote")>>),
    Case("race",100,10,<<>>)
}
D == s.chain.memory.venue
Program == s.plan.steps
Init == \E p \in Plans : s=[plan |-> p,room |-> p.room,chain |-> R!Start(Initial(p.cash)),i |-> 1,ok |-> TRUE]
Delta(d,step) ==
    LET a == step.a
        w == a.who
        q == step.q
        row(v,r) == [v EXCEPT !.done=Append(@,r)]
    IN CASE step.status="pause" -> [d EXCEPT !.paused=TRUE]
         [] step.status="stage" -> [d EXCEPT !.wallet[w]=@-a.value, !.pending[w]=a]
         [] step.status="burned" ->
              row([d EXCEPT !.wallet[w]=@+q, !.lp[w]=@-a.value,
                       !.t=@-a.value, !.h=IF d.t=a.value THEN 0 ELSE @-q,
                       !.treasury=IF d.t=a.value THEN @+d.h-q ELSE @],Row(a,"burned",q))
         [] OTHER ->
              LET p == d.pending[w]
                  mint == step.status="minted"
              IN row([d EXCEPT !.pending[w]=Blank, !.wallet[w]=IF mint THEN @ ELSE @+p.value,
                      !.lp[w]=@+q, !.t=@+q, !.h=IF mint THEN @+p.value ELSE @],Row(p,step.status,q))
Transition(step) ==
    LET a == step.a
        c == s.chain
        x == Apply(c,a,step.status="no" /\ step.q="trap")
        v == x.chain.memory.venue
        answer == IF step.status#"no" THEN "commit" ELSE step.q
        ok == x.ok /\ x.reply=answer /\
              (IF step.status="no" THEN x.chain=c
               ELSE /\ v=Delta(D,step)
                    /\ x.chain.history=Append(c.history,a)
                    /\ (step.status="minted" /\ D.t>0 => step.q*D.h<=D.pending[a.who].value*D.t)
                    /\ (step.status="burned" => step.q=Quote(a.value*D.h,D.t)))
    IN s'=[s EXCEPT !.i=@+1, !.chain=x.chain, !.ok=@ /\ ok]
CmdIs(op) == s.i<=Len(Program) /\ Program[s.i].a.op=op
Reserve == /\ CmdIs("stage")
           /\ Transition(Program[s.i])
DecidePending == /\ s.i<=Len(Program) /\ Program[s.i].a.op \notin {"stage","burn","pause"}
                 /\ Transition(Program[s.i])
Redeem == /\ CmdIs("burn")
          /\ Transition(Program[s.i])
Halt == /\ CmdIs("pause")
        /\ Transition(Program[s.i])
\* Independently enumerate all relative orderings of both owners' entry
\* and decisions. Pause may precede, interrupt or follow either one.
Racing == s.plan.id="race"
Request(w) ==
    /\ Racing /\ ~D.paused /\ D.pending[w]=Blank /\ Find(D,w,1)=Empty
    /\ Transition(St(IF w=1 THEN Seed ELSE Stage(2,100)))
Resolve(w) ==
    /\ Racing /\ D.pending[w]#Blank
    /\ Transition(IF D.paused THEN Step(Finish(w,"fresh"),"paused",0)
                  ELSE IF w=2 /\ D.t=0 THEN Step(Finish(w,"fresh"),"minimum",0)
                  ELSE Mint(w,IF w=1 THEN 10000 ELSE 90))
Release(w) ==
    /\ Racing /\ D.pending[w]#Blank
    /\ Transition(Step(Finish(w,"cancel"),"cancelled",0))
StopRace == Racing /\ ~D.paused /\ Transition(Stop)
Next == Reserve \/ DecidePending \/ Redeem \/ Halt \/ StopRace
        \/ (\E w \in People : Request(w) \/ Resolve(w) \/ Release(w))
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* At every prefix, check both possible full redemption orders, including
\* during pause and when this journal has only the reserved tail left.
CanExit(c,w) ==
    LET d == c.memory.venue
        n == d.lp[w]
        a == Burn(w,8,n)
        x == Apply(c,a,FALSE)
        wanted == Quote(n*d.h,d.t)
        step == Pay(w,8,n,wanted)
    IN IF n=0 THEN TRUE ELSE
       /\ wanted>0 /\ x.ok /\ x.reply="commit"
       /\ x.chain.memory.venue=Delta(d,step)
       /\ x.chain.history=Append(c.history,a) /\ Available(x.chain)>=Rights(x.chain.memory.venue)
       /\ R!Replays(Initial(s.plan.cash),Owners,Reduce,x.chain)
Exits(w) ==
    LET d == s.chain.memory.venue
        n == d.lp[w]
        c == IF n=0 THEN s.chain ELSE Apply(s.chain,Burn(w,8,n),FALSE).chain
    IN CanExit(s.chain,w) /\ CanExit(c,3-w)
LendingCashSafety ==
    LET old == Initial(s.plan.cash)
    IN /\ s.ok
       /\ s.chain.memory=[old EXCEPT !.venue=D]
       /\ D.held=old.venue.held /\ D.lock=old.venue.lock /\ D.pools=old.venue.pools
       /\ D.h>=D.t /\ D.t=Sum(D.lp) /\ (D.t=0 <=> D.h=0)
       /\ \A w \in People : D.wallet[w]>=0 /\ (D.lp[w]=0 \/ D.lp[w]>=2)
       /\ Sum(D.wallet)+D.pending[1].value+D.pending[2].value+D.h+D.treasury=Sum(old.venue.wallet)
       /\ Available(s.chain)>=Rights(D)
       /\ R!Replays(old,Owners,Reduce,s.chain)
       /\ Exits(1) /\ Exits(2)
       /\ \A j \in DOMAIN D.done :
          LET row == D.done[j]
              a == row.request
              repeated == Apply(s.chain,a,FALSE)
          IN /\ Find(D,a.who,a.key)=row
             /\ repeated.ok /\ repeated.reply="prior" /\ repeated.receipt=row /\ repeated.chain=s.chain
Done(id) == s.plan.id=id /\ s.i>Len(Program)
NeverMinimum == ~Done("first")
NeverSmall == ~Done("low")
NeverSpendAll == ~Done("all")
NeverDust == ~Done("tiny")
NeverZero == ~Done("zero")
NeverProtected == ~Done("gap")
NeverOwnership == ~Done("owner")
NeverFresh == ~Done("price")
NeverExpired == ~Done("expire")
NeverCancel == ~Done("cancel")
NeverPause == ~Done("pause")
NeverCapacity == ~Done("capacity")
NeverReserved == ~Done("tail")
NeverSplit == ~Done("split")
NeverLost == ~Done("lost")
NeverStageRollback == ~Done("stageTrap")
NeverMintRollback == ~Done("mintTrap")
NeverExitRollback == ~Done("exitTrap")
NeverContended == ~Done("parallel")
NeverOrdered == ~Done("ordinary")
NeverDepart == ~Done("depart")
NeverCollision == ~Done("collision")
NeverMintQuote == ~Done("lateMint")
NeverCashQuote == ~Done("lateCash")
NeverBurnQuote == ~Done("lateBurn")
NeverRace == ~(Racing /\ D.paused /\ D.lp = <<10000,0>>
               /\ Find(D,2,1).status="paused" /\ s.chain.history[1]=Stage(2,100))
NeverConcurrent == ~(Racing /\ D.lp = <<10000,90>> /\ s.chain.history[1]=Stage(2,100))
NeverReversed == ~(Racing /\ Find(D,2,1).status="minimum" /\ D.lp = <<10000,0>>
                   /\ s.chain.history[1]=Seed)
============================================================================
