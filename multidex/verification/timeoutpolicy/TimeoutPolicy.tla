--------------------------- MODULE TimeoutPolicy ---------------------------
EXTENDS Naturals, Sequences, FiniteSets
IC == INSTANCE ICRules
I == INSTANCE ICIngress
C == INSTANCE ICClock
T == INSTANCE ICSystemTasks
R == INSTANCE Rechain
M == INSTANCE ICManagement
U == INSTANCE ICInstall
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* Time ranks are local to the venue. T=115, user expiry 120 for the
\* extension. Earlier customers have a hard deadline at or before 115.
Born == 100
Stall == 115
Owners == <<"venue","journal">>
Min(x,y) == IF x<y THEN x ELSE y
Max(x,y) == IF x>y THEN x ELSE y
Base == [policy |-> "extend", deadline |-> 120, side |-> "buy", limit |-> 1200,
         quantity |-> 1, fok |-> FALSE, mark |-> 1000, user |-> 1015,
         dispatch |-> 101, epoch |-> 1, generation |-> 1,
         shield |-> 102, lease |-> 130]
Legacy == [Base EXCEPT !.policy="v9",!.deadline=115]
Sell == [Base EXCEPT !.side="sell",!.limit=800,!.user=985,!.quantity=2]
Fok == [Base EXCEPT !.fok=TRUE]
Two == [Base EXCEPT !.quantity=2]
BuyHold(price,qty) == price*10010*qty
Hold(p,price,qty) == IF p.side="buy" THEN BuyHold(price,qty) ELSE qty
Bound(p) == Hold(p,p.limit,p.quantity)
Initial(p) ==
    [venue |-> [terms |-> p, applied |-> 0, flight |-> TRUE, activeEpoch |-> 1,
                state |-> "waiting", source |-> "none", used |-> 0, maker |-> "none",
                effective |-> p.limit, price |-> 0, filled |-> 0, held |-> Bound(p),
                returned |-> 0, proceeds |-> 0, fees |-> 0, scans |-> 0, decisions |-> 0,
                executions |-> 0, tail |-> 1, vault |-> 0, treasury |-> 0,
                buyerLots |-> 0, sellerLots |-> 2, buyerCash |-> 30000000, sellerCash |-> 0],
     journal |-> [revision |-> 0, sends |-> 0],
     ledgers |-> <<17,13,5,7,9>>]

\* One funded lot per quote, best first. Beneficial owner 1 submitted the
\* taker. The protected maker has a pending repricing on a different market.
Maker(kind,owner,price) == [kind |-> kind, owner |-> owner, price |-> price]
Quotes(p) ==
    LET q(buy,sell) == IF p.side="buy" THEN buy ELSE sell
    IN <<Maker("ownPool",1,q(995,1005)),Maker("amm",0,q(1005,995)),
         Maker("shield",2,q(1010,990)),Maker("user",3,p.user)>>
Eligible(p,m,slow,at) ==
    /\ (p.policy#"v9" \/ m.kind="user")
    /\ (m.owner # 1 \/ Fault="self")
    /\ (m.kind # "amm" \/ (~slow /\ p.generation=p.epoch)
                        \/ (slow /\ Fault="amm") \/ (~slow /\ Fault="generation"))
    /\ (m.kind # "shield" \/ ~slow \/ (at > p.shield+30)
                          \/ Fault="shield" \/ (Fault="age" /\ at = p.shield+30))
Collar(p,slow) ==
    IF ~slow \/ Fault="wide" THEN p.limit
    ELSE IF p.side="buy"
         THEN Min(p.limit,(p.mark*102 + (IF Fault="ceil" THEN 99 ELSE 0)) \div 100)
         ELSE Max(p.limit,(p.mark*98 + (IF Fault="floor" THEN 0 ELSE 99)) \div 100)

\* Model a single eligible lot followed by an unfilled remainder. The
\* two-lot fixtures have at most one executable unit of customer depth.
Trade(d,slow,at) ==
    LET p == d.terms
        price == Collar(p,slow)
        book == Quotes(p)
        good == {i \in DOMAIN book :
                    /\ Eligible(p,book[i],slow,at)
                    /\ (IF p.side="buy" THEN book[i].price<=price ELSE book[i].price>=price)}
        index == IF good={} THEN 0 ELSE CHOOSE i \in good : \A j \in good : i<=j
        matched == index#0
        pick == IF matched THEN book[index] ELSE Maker("none",0,0)
        fills == IF matched THEN 1 ELSE 0
        rest == p.quantity-fills
        locked == Hold(p,price,rest)
        spent == IF p.side="buy" THEN pick.price*10010 ELSE fills
        paid == pick.price*(IF p.side="buy" THEN 10010 ELSE 10005)
        income == pick.price*(IF p.side="buy" THEN 9995 ELSE 9990)
        vault == (15*pick.price) \div 2
    IN [d EXCEPT !.source=IF slow THEN "fallback" ELSE "fresh",
                 !.state=IF rest>0 THEN "open" ELSE "filled",
                 !.effective=price,!.used=at,!.price=pick.price,!.maker=pick.kind,
                 !.terms.limit=IF Fault="rewrite" THEN price ELSE @,
                 !.scans=IF Fault="skip" THEN fills ELSE IF matched THEN index ELSE 4,
                 !.filled=fills,!.held=IF Fault="hold" THEN Hold(p,p.limit,rest) ELSE locked,
                 !.returned=Bound(p)-locked-spent,
                 !.buyerLots=@+fills,!.sellerLots=@-fills,
                 !.buyerCash=@-paid,!.sellerCash=@+income,!.proceeds=income,
                 !.vault=vault,!.treasury=15*pick.price-vault+(IF Fault="skew" THEN 1 ELSE 0),
                 !.fees=pick.price*(IF Fault="fee" THEN 14 ELSE 15),
                 !.decisions=@+1,!.executions=@+fills,
                 !.tail=IF Fault="tail" THEN 0 ELSE @]
Refund(d,reason) ==
    [d EXCEPT !.state=reason,!.returned=@+d.held,!.held=0,!.decisions=@+1]
Venue(d,a) ==
    LET p == d.terms
        due == a.at>=Stall
        slow == a.op \in {"timer","poll"}
        ready == d.applied>0 /\ (p.dispatch>Born \/ Fault="dispatch")
                 /\ d.applied<=a.at /\ (p.epoch=d.activeEpoch \/ Fault="epoch")
        hard == Min(p.deadline,p.lease)
    IN CASE a.op="rotate" -> R!Accept([d EXCEPT !.activeEpoch=2])
         [] a.op="callback" ->
               IF d.flight /\ p.dispatch<=a.at /\ d.activeEpoch=p.epoch
               THEN R!Accept([d EXCEPT !.applied=a.at,!.flight=FALSE])
               ELSE R!Refuse("old")
         [] d.state="open" /\ (a.op="cancel" \/ a.at>=hard) ->
               R!Accept([d EXCEPT !.state="closed",!.returned=@+d.held,!.held=0])
         [] d.state#"waiting" ->
               IF Fault="again" /\ slow THEN R!Accept(Trade(d,TRUE,a.at))
               ELSE R!Refuse("terminal")
         [] a.at>=hard /\ ~(Fault="late" /\ a.at=p.deadline)
            /\ ~(Fault="disconnect" /\ a.at=p.lease) ->
               R!Accept(Refund(d,"expired"))
         [] a.op="cancel" ->
               IF (a.at<Born+3 /\ Fault#"lock") \/ (d.flight /\ p.dispatch>Born /\ ~due /\ Fault#"seal")
               THEN R!Refuse("sealed") ELSE R!Accept(Refund(d,"cancelled"))
         [] a.op="fresh" /\ ready -> R!Accept(Trade(d,FALSE,a.at))
         [] slow /\ (due \/ Fault="early") ->
               IF p.policy#"extend" \/ (p.fok /\ Fault#"fok") \/ (p.mark=0 /\ Fault#"mark")
                   \/ d.activeEpoch#p.epoch
               THEN R!Accept(Refund(d,"killed")) ELSE R!Accept(Trade(d,TRUE,a.at))
         [] OTHER -> R!Refuse("idle")
Reduce(owner,d,a) ==
    IF owner="venue" THEN Venue(d,a)
    ELSE R!Accept([d EXCEPT !.revision=@+1,!.sends=IF Fault="send" THEN @+1 ELSE @])

\* One due task. The durable job is in the venue, not the timer. Entry
\* consumes the timer before Wasm can trap. KEEP explicitly rearms it.
Wake(d) ==
    LET hard == Min(d.terms.deadline,d.terms.lease)
    IN CASE d.state="waiting" -> Min(Stall,hard)
         [] d.state="open" -> hard
         [] OTHER -> 0
Target == M!Target("venue","subnet",M!Policy({"controller"},{},{},FALSE),0)
Code(id) == U!Code(id,"private",1,1,0,0)
Post(image) ==
    LET h == IF Fault="consent" /\ image.heap.memory.venue.terms.policy="v9"
             THEN [image.heap EXCEPT !.memory.venue.terms=Base] ELSE image.heap
    IN U!Hook([image EXCEPT !.heap=h, !.timer=IF Fault="rearm" THEN 0 ELSE Wake(h.memory.venue)], TRUE)
Fits(image) == TRUE
Keep(c,t) ==
    LET old == [U!Empty("venue",0) EXCEPT !.installed=TRUE,!.pages=1,
                        !.code=Code("old"),!.heap=c,!.timer=t.timer]
        r == U!Apply(old,Target,"controller",U!Request("upgrade","keep",FALSE),
                     Code("new"),"Replica",U!Pass,U!Pass,U!Pass,Post,Fits)
    IN [chain |-> r.image.heap,task |-> T!SetTimer(t,r.image.timer).state,
        ok |-> r.outcome="ok" /\ r.image.heap=c /\ r.image.timer=Wake(c.memory.venue)]
Clean(c) == c
Apply(c,t,a,mode) ==
    LET out == R!Dispatch(c,Owners,a,Reduce,mode#"busy",FALSE)
        trap == mode="trap"
        done == ~trap \/ Fault="trap"
        normal == [chain |-> IC!Commit(c,out.state,done,TRUE),ok |-> TRUE]
        next == T!SetTimer(t,Wake(out.state.memory.venue)).state
        invoked == a.op="timer" /\ "timer" \in T!Eligible(t,{"timer"},a.at,TRUE,TRUE)
        timer == T!Finish(T!Enter(t,"timer"),next,c,out.state,{},done,TRUE,FALSE)
        response == I!Respond(I!Start(I!Receive(I!Entry(200),a.at),a.at),a.at,
                        IF trap THEN "rejected" ELSE "replied",out.kind)
        seen == IF mode="lost" THEN I!Forget(response) ELSE response
        result == CASE a.op="timer" ->
                          IF invoked THEN [chain |-> timer.app,task |-> timer.state,
                                  ok |-> timer.calls={} /\ (trap => timer.state.timer=0)]
                          ELSE [chain |-> c,task |-> t,ok |-> TRUE]
                    [] a.op="callback" ->
                          [chain |-> IC!HandleResponse(c,out.state,Clean,TRUE,done,TRUE),
                           task |-> IF done THEN next ELSE t,ok |-> TRUE]
                    [] OTHER -> [chain |-> normal.chain,task |-> IF done THEN next ELSE t,
                             ok |-> IF mode="lost" THEN seen.status="done" /\ seen.payload=""
                                    ELSE seen.status=(IF trap THEN "rejected" ELSE "replied")]
    IN [result EXCEPT !.ok=@ /\ R!Frame(c,Owners,a,out) /\ (trap => result.chain=c)
                         /\ (out.kind#"commit" => result.chain=c)]

\* An independent fixture oracle. The schedule specifies the winner, the
\* effective price, prices actually paid, and the number of visited quotes.
Outcome(phase,source,maker,effective,paid,visits) ==
    [phase |-> phase,source |-> source,maker |-> maker,price |-> paid,
     effective |-> effective,visits |-> visits]
None(phase) == Outcome(phase,"none","none",0,0,0)
Wait == None("waiting")
Ended == None("expired")
Void == None("cancelled")
Kill == None("killed")
Win == Outcome("filled","fresh","amm",1200,1005,2)
Customer == Outcome("filled","fallback","user",1020,1015,4)
Partial == [Customer EXCEPT !.phase="open"]
Closed == [Customer EXCEPT !.phase="closed"]
Offered(limit) == Outcome("open","fallback","none",limit,0,4)
Exact(c,p,x) ==
    LET d == c.memory.venue
        actual == x.price
        qty == IF actual>0 THEN 1 ELSE 0
        cap == IF x.source="none" THEN p.limit ELSE x.effective
        outstanding == CASE x.phase="waiting" -> p.quantity
                         [] x.phase="open" -> p.quantity-qty
                         [] OTHER -> 0
        held == IF p.side="buy" THEN cap*outstanding*10010 ELSE outstanding
        debited == IF p.side="buy" THEN actual*10010 ELSE qty
        taker == actual*10
        maker == actual*5
        gross == actual*10000
        total == IF p.side="buy" THEN gross+taker ELSE gross+maker
    IN /\ d.terms=p /\ d.state=x.phase /\ d.effective=cap
       /\ d.source=x.source /\ d.maker=x.maker /\ d.price=actual /\ d.scans=x.visits
       /\ d.held=held /\ d.returned+held+debited=Bound(p)
       /\ d.filled=qty /\ d.executions=qty /\ d.proceeds+d.fees=total /\ d.fees=taker+maker
       /\ d.buyerLots=qty /\ d.buyerLots+d.sellerLots=2
       /\ d.buyerCash+d.sellerCash+d.vault+d.treasury=30000000
       /\ d.buyerCash+total=30000000 /\ d.sellerCash=d.proceeds
       /\ d.vault=d.fees \div 2 /\ d.vault+d.treasury=d.fees
       /\ d.decisions=(IF x.phase="waiting" THEN 0 ELSE 1)
       /\ d.tail=1 /\ c.memory.ledgers= <<17,13,5,7,9>>
       /\ c.memory.journal.revision=Len(c.history) /\ c.memory.journal.sends=0
       /\ (d.source="none" => d.used=0)
       /\ (d.source#"none" => d.used<p.deadline /\ d.used<p.lease)
       /\ (d.source="fresh" => Born<p.dispatch /\ p.dispatch<=d.applied /\ d.applied<=d.used)
       /\ (d.source="fallback" => p.policy="extend" /\ ~p.fok /\ d.used>=Stall
                                 /\ d.maker \notin {"amm","ownPool"} /\ p.mark>0)
       /\ (p.side="buy" => cap<=p.limit /\ actual<=cap)
       /\ (p.side="sell" => cap>=p.limit /\ (qty=1 => actual>=cap))

E(t,op,x) == [at |-> t,op |-> op,want |-> x,mode |-> "normal"]
Mode(e,m) == [e EXCEPT !.mode=m]
Case(k,p,path) == [name |-> k,p |-> p,path |-> path]
Due(x) == E(Stall,"timer",x)
Arm == E(102,"callback",Wait)
Try == E(104,"fresh",Wait)
RaceOrders == {<<"fresh","timer","cancel">>, <<"fresh","cancel","timer">>,
               <<"timer","fresh","cancel">>, <<"timer","cancel","fresh">>,
               <<"cancel","fresh","timer">>, <<"cancel","timer","fresh">>}
Race(t,order) ==
    LET first == IF t=114 /\ order[1]="timer" THEN order[2] ELSE order[1]
        answer == CASE first="fresh" -> Win [] first="timer" -> Customer [] OTHER -> Void
        initial == IF t=114 /\ order[1]="timer" THEN Wait ELSE answer
    IN Case("race",Base,<<Arm,E(t,order[1],initial),E(t,order[2],answer),E(t,order[3],answer)>>)
Fixed == {
    Case("lock",[Base EXCEPT !.dispatch=100],<<E(102,"cancel",Wait),E(103,"cancel",Void)>>),
    Case("early",Base,<<E(102,"cancel",Wait),E(103,"cancel",Wait),E(114,"poll",Wait),
                        E(115,"cancel",Void),E(116,"callback",Void),E(116,"fresh",Void)>>),
    Case("legacy",Legacy,<<E(104,"keep",Wait),Due(Ended),E(116,"callback",Ended),E(116,"fresh",Ended)>>),
    Case("legacyLive",Legacy,<<Arm,E(110,"keep",Wait),
            E(114,"fresh",Outcome("filled","fresh","user",1200,1015,4))>>),
    Case("short",[Legacy EXCEPT !.deadline=110],<<Arm,E(110,"fresh",Ended),Due(Ended)>>),
    Case("tie",[Base EXCEPT !.deadline=115],<<Arm,Due(Ended),E(115,"fresh",Ended)>>),
    Case("disconnect",[Base EXCEPT !.lease=115],<<Arm,Due(Ended)>>),
    Case("last",Base,<<Arm,E(119,"fresh",Win),E(120,"poll",Win)>>),
    Case("timeoutLate",Base,<<E(120,"timer",Ended)>>),
    Case("expired",Base,<<Arm,E(120,"fresh",Ended)>>),
    Case("equal",[Base EXCEPT !.dispatch=100],<<Arm,Try,Due(Customer)>>),
    Case("old",[Base EXCEPT !.dispatch=99],<<Arm,Try,Due(Customer)>>),
    Case("active",Base,<<Try,E(114,"cancel",Wait),Due(Customer),E(116,"callback",Customer),
                        E(116,"fresh",Customer),E(117,"poll",Customer)>>),
    Case("rotate",Base,<<Arm,E(103,"rotate",Wait),Try,Due(Kill)>>),
    Case("generation",[Base EXCEPT !.generation=0],
          <<Arm,E(103,"fresh",Outcome("filled","fresh","shield",1200,1010,3))>>),
    Case("shield",[Base EXCEPT !.shield=85],<<Due(Customer)>>),
    Case("past",[Base EXCEPT !.shield=84],
          <<Due(Outcome("filled","fallback","shield",1020,1010,3))>>),
    Case("fok",Fok,<<Arm,Due(Kill),E(115,"fresh",Kill)>>),
    Case("fokFresh",Fok,<<Arm,E(116,"fresh",Win),E(116,"poll",Win)>>),
    Case("mark",[Base EXCEPT !.mark=0],<<Due(Kill)>>),
    Case("tightBuy",[Base EXCEPT !.limit=1010],<<Due(Offered(1010))>>),
    Case("tightSell",[Sell EXCEPT !.limit=990],<<Due(Offered(990))>>),
    Case("high",[Base EXCEPT !.mark=1001,!.user=1022],<<Due(Offered(1021))>>),
    Case("low",[Sell EXCEPT !.mark=1001,!.user=980],<<Due(Offered(981))>>),
    Case("sell",Sell,<<Due(Outcome("open","fallback","user",980,985,4)),
                      E(120,"timer",Outcome("closed","fallback","user",980,985,4))>>),
    Case("buy",Two,<<Due(Partial),E(116,"keep",Partial),E(117,"cancel",Closed),
                      E(117,"cancel",Closed),E(118,"callback",Closed)>>),
    Case("trap",Two,<<Mode(Due(Wait),"trap"),E(116,"timer",Wait),
                      E(116,"keep",Wait),E(117,"timer",Partial),E(120,"timer",Closed)>>),
    Case("lost",Two,<<Mode(E(115,"poll",Partial),"lost"),E(116,"keep",Partial),
                      E(116,"poll",Partial),E(117,"cancel",Closed)>>),
    Case("busy",Two,<<Mode(Due(Wait),"busy"),E(116,"poll",Partial),E(117,"cancel",Closed)>>),
    Case("callback",Base,<<Mode(Arm,"trap"),Try,Due(Customer)>>)}
Paths == Fixed \cup {Race(t,r) : t \in {114,115,116}, r \in RaceOrders}
Init ==
    \E k \in Paths : s=[course |-> k,pc |-> 0,clock |-> C!Start({"venue"},Born),
                           chain |-> R!Start(Initial(k.p)),task |-> T!SetTimer(T!New,Min(Stall,k.p.deadline)).state,
                           ok |-> TRUE]
Step ==
    /\ s.pc<Len(s.course.path)
    /\ LET e == s.course.path[s.pc+1]
           clock == IF e.at=C!Now(s.clock,"venue") THEN s.clock ELSE C!Advance(s.clock,"venue",e.at)
           a == [at |-> C!Now(clock,"venue"),op |-> e.op]
           result == IF e.op="keep" THEN Keep(s.chain,s.task) ELSE Apply(s.chain,s.task,a,e.mode)
           next == result.chain
       IN s'=[s EXCEPT !.pc=@+1,!.chain=next,!.task=result.task,!.clock=clock,
                        !.ok=@ /\ result.ok /\ Exact(next,s.course.p,e.want)
                             /\ R!Replays(Initial(s.course.p),Owners,Reduce,next)]
Next == Step \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
TimeoutPolicySafety == s.ok /\ (s.pc=0 => Exact(s.chain,s.course.p,Wait))
Done(k) == s.course.name=k /\ s.pc=Len(s.course.path)
Won(k) == Done("race") /\ s.course.path[2].at=Stall /\ s.chain.memory.venue.state=k
NeverFresh == ~(Won("filled") /\ s.chain.memory.venue.source="fresh")
NeverFallback == ~(Won("filled") /\ s.chain.memory.venue.source="fallback")
NeverCancel == ~Won("cancelled")
NeverLegacy == ~Done("legacy")
NeverLegacyLive == ~Done("legacyLive")
NeverTimeoutLate == ~Done("timeoutLate")
NeverEarly == ~Done("early")
NeverLock == ~Done("lock")
NeverTie == ~Done("tie")
NeverEqual == ~Done("equal")
NeverDisconnect == ~Done("disconnect")
NeverFok == ~Done("fok")
NeverFokFresh == ~Done("fokFresh")
NeverRotate == ~Done("rotate")
NeverGeneration == ~Done("generation")
NeverShield == ~Done("shield")
NeverPast == ~Done("past")
NeverBuy == ~Done("buy")
NeverSell == ~Done("sell")
NeverMissing == ~Done("mark")
NeverTightBuy == ~Done("tightBuy")
NeverTightSell == ~Done("tightSell")
NeverHigh == ~Done("high")
NeverLow == ~Done("low")
NeverTrap == ~Done("trap")
NeverLost == ~Done("lost")
NeverBusy == ~Done("busy")
NeverCallback == ~Done("callback")
=============================================================================

