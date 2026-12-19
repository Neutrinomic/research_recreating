------------------------------ MODULE StallPolicy ------------------------------
EXTENDS Naturals, Sequences
C == INSTANCE ICClock
I == INSTANCE ICIngress
IC == INSTANCE ICRules
T == INSTANCE ICSystemTasks
R == INSTANCE Rechain

CONSTANT Fault
VARIABLE s
vars == <<s>>

\* One clock for the venue. Keep the fixture's whole seconds and offsets
\* of a few ns ordered exactly, compressing each unobserved gap for TLC.
Sec == 100
Born == 200 * Sec
Stall == Born + 15 * Sec
Hard == Born + 20 * Sec
Age == 180 * Sec
Cash == 100000000
Lot == 1000000
Cap == 120
Mark == 100
Held == 1201200
Owners == <<"venue","maker">>
Earlier(x,y) == IF x=0 THEN y ELSE IF y=0 THEN x ELSE IF x<y THEN x ELSE y
Base == [fok |-> FALSE, legacy |-> FALSE, count |-> 1, deadline |-> Hard,
         lease |-> 0, flight |-> TRUE, old |-> Born-6*Sec, dispatch |-> Born+14*Sec]
Quiet == [Base EXCEPT !.flight=FALSE]
Fok == [Base EXCEPT !.fok=TRUE]
Prior(p) == [flight |-> p.flight, dispatch |-> p.old-Sec, observed |-> p.old,
             applied |-> p.old+4, epoch |-> 1]
Row(p,i) ==
    [key |-> i, created |-> Born+(i-1)*Sec, deadline |-> p.deadline+(i-1)*Sec,
     status |-> IF p.legacy THEN 17 ELSE IF p.fok THEN 33 ELSE 49,
     submitted |-> Cap, reserved |-> Held, source |-> 0, final |-> 0, price |-> 0,
     id |-> 0, dispatch |-> 0, observed |-> 0, applied |-> 0]
Initial(p) ==
    [venue |-> [rows |-> [i \in 1..p.count |-> Row(p,i)], pending |-> 1,
                free |-> Cash-p.count*Held, held |-> p.count*Held, bought |-> 0,
                makerBase |-> Cash, makerQuote |-> 0, vault |-> 0, treasury |-> 0,
                fills |-> 0, revision |-> 0],
     maker |-> [lease |-> p.lease, fired |-> 0],
     ledgers |-> <<1,2,3,4,5>>]
Waiting(v) == v.pending <= Len(v.rows)
Wake(m) ==
    LET v == m.venue
        due == IF Waiting(v) THEN
                   LET r == v.rows[v.pending]
                   IN IF Fault="timer" THEN r.deadline ELSE Earlier(r.deadline,r.created+15*Sec)
               ELSE 0
    IN Earlier(due,m.maker.lease)

\* The selector alone inspects the publication. P is the final report.
\* A due S or timer consumes a qualifying later publication before
\* considering prior-price execution. The caller cannot select a winner.
Select(m,f,op,at) ==
    LET v == m.venue
        open == Waiting(v)
        k == IF open THEN v.pending ELSE 1
        r == v.rows[k]
        stalled == at>=r.created+15*Sec \/ Fault="early"
        lease == m.maker.lease>0 /\ at>=m.maker.lease /\ Fault#"lease"
        expired == IF Fault="late" THEN at>r.deadline ELSE at>=r.deadline
        recent == f.observed>0 /\ f.observed<=at /\ f.applied<=at /\
                  (IF Fault="age" THEN at<=f.applied+Age ELSE at<=f.observed+Age)
        fresh == recent /\ (f.dispatch>r.created \/ (Fault="stamp" /\ f.dispatch=r.created))
                 /\ ~(Fault="fresh" /\ stalled)
        service == op \in {"S","T"}
        action(status,source,reply) ==
            [key |-> k, at |-> at, status |-> status, source |-> source, reply |-> reply,
             dispatch |-> IF source \in {1,3} THEN f.dispatch ELSE 0,
             observed |-> IF source \in {1,3} THEN f.observed ELSE 0,
             applied |-> IF source \in {1,3} THEN f.applied ELSE 0,
             mark |-> IF source \in {1,3} THEN Mark ELSE 0]
        idle(code) == action(0,0,code)
    IN CASE op \in {"P","rotate"} -> idle(0)
         [] op="conflict" -> idle(10)
         [] op="retry" -> idle(0)
         [] service /\ lease /\ ~open -> action(1,0,0)
         [] ~open -> idle(IF op="C" /\ r.status \in {34,35,50} THEN 13 ELSE 0)
         [] expired -> action(IF r.status=17 THEN 21 ELSE 53,0,0)
         [] lease -> action(54,0,0)
         [] op="pause" -> action(55,0,0)
         [] f.epoch#1 /\ Fault#"epoch" -> action(56,0,0)
         [] op="C" -> IF (at<r.created+3*Sec \/ (f.flight /\ ~stalled /\ Fault#"seal"))
                       THEN idle(14) ELSE action(52,0,0)
         [] op \in {"Q","I"} ->
                 IF Fault="sweep" /\ stalled /\ op="I" THEN action(1,0,7)
                 ELSE idle(IF (fresh \/ stalled) /\ Fault#"barrier" THEN 7 ELSE 0)
         [] fresh -> action(IF r.status=33 THEN 34 ELSE 50,1,0)
         [] ~stalled -> idle(0)
         [] r.status=33 /\ Fault#"fok" -> action(35,5,0)
         [] ~recent -> action(57,5,0)
         [] OTHER -> action(50,3,0)

\* Recorded actions carry only the selected evidence. No selector, clock
\* or publication read is used on replay. The modelled book has enough
\* depth to fill every tested lot, including the two same-market requests.
Trade(a) == a.source \in {1,3}
Reduce(owner,d,a) ==
    CASE a.status=0 -> R!Refuse(a.reply)
      [] owner="maker" ->
           IF a.status \in {1,54} THEN R!Accept([lease |-> 0, fired |-> a.at])
           ELSE R!Accept(d)
      [] a.status=1 -> R!Accept([d EXCEPT !.revision=@+1])
      [] OTHER ->
           LET row == d.rows[a.key]
               gross == IF Trade(a) THEN (Lot*a.mark) \div 100 ELSE 0
               taker == gross \div 1000
               maker == gross \div 2000
               fee == maker+taker
               qty == IF Trade(a) THEN Lot ELSE 0
               limit == IF ~Trade(a) THEN 0
                        ELSE IF a.source=1 \/ Fault="wide" THEN row.submitted
                        ELSE Earlier(row.submitted,(a.mark*102) \div 100)
               next == [row EXCEPT !.status=a.status,!.source=a.source,!.final=a.at,
                            !.price=limit,!.id=IF Trade(a) THEN d.fills+2 ELSE 0,
                            !.dispatch=a.dispatch,!.observed=a.observed,!.applied=a.applied]
           IN R!Accept([d EXCEPT !.rows[a.key]=next,!.pending=@+(IF Fault="tail" /\ Len(d.rows)=2 THEN 2 ELSE 1),
                   !.revision=@+1,!.held=@-row.reserved,!.free=@+row.reserved-gross-taker,
                   !.bought=@+qty,!.makerBase=@-qty,!.makerQuote=@+gross-maker,
                   !.vault=@+(fee \div 2),!.treasury=@+fee-(fee \div 2)+(IF Fault="fee" /\ Trade(a) THEN 1 ELSE 0),
                   !.fills=@+(IF Trade(a) THEN 1 ELSE 0)])

Turn(c,f,t,e,at,p) ==
    LET task == e.op="T"
        enabled == ~task \/ "timer" \in T!Eligible(t,{"timer"},at,TRUE,TRUE)
        a == Select(c.memory,f,e.op,at)
        out == R!Dispatch(c,Owners,a,Reduce,TRUE,FALSE)
        done == e.mode#"trap" \/ Fault="trap"
        nextFeed == CASE e.op="P" -> [f EXCEPT !.flight=FALSE,!.dispatch=p.dispatch,
                                             !.observed=p.dispatch+1,!.applied=at]
                      [] e.op="rotate" -> [f EXCEPT !.epoch=2]
                      [] OTHER -> f
        armed == T!SetTimer(t,Wake(out.state.memory)).state
        timer == T!Finish(T!Enter(t,"timer"),armed,c,out.state,{},done,TRUE,FALSE)
        reply == I!Respond(I!Start(I!Receive(I!Entry(at+Sec),at),at),at,
                            IF done THEN "replied" ELSE "rejected",a.reply)
        seen == IF e.mode="lost" THEN I!Forget(reply) ELSE reply
        observed == IF e.mode="lost" THEN seen.status="done" /\ seen.payload=""
                    ELSE IF e.mode="trap" THEN seen.status="rejected"
                    ELSE seen.status="replied" /\ seen.payload=e.reply
        ok == /\ R!Frame(c,Owners,a,out)
              /\ (IF task THEN timer.calls={} /\ (~done => timer.state.timer=0)
                  ELSE IF e.op="Q" THEN out.state=c /\ a.reply=e.reply ELSE observed)
    IN IF ~enabled THEN [chain |-> c,task |-> t,feed |-> f,ok |-> TRUE]
       ELSE [chain |-> IF task THEN timer.app ELSE IC!Commit(c,out.state,done,TRUE),
             task |-> IF task THEN timer.state ELSE IF done THEN armed ELSE t,
             feed |-> IC!Commit(f,nextFeed,done,TRUE),ok |-> ok]

\* Independently specified changes from stall-race.mjs and stall-trade.mjs.
\* Each step checks the expected response, receipt and actual wallet deltas.
Exact(c,n,f,e) ==
    LET old == c.memory.venue
        v == n.memory.venue
        m == n.memory.maker
        i == old.pending
        x == e.effect
        hit == x \in {"fresh","stall","freshFok"}
        status == CASE x="freshFok" -> 34 [] hit -> 50 [] x="cancel" -> 52
                    [] x="expired" -> 53 [] x="legacy" -> 21 [] x="lease" -> 54
                    [] x="pause" -> 55 [] x="reset" -> 56 [] x="stale" -> 57
                    [] x="kill" -> 35 [] OTHER -> 0
        source == CASE x \in {"fresh","freshFok"} -> 1 [] x="stall" -> 3
                    [] x \in {"stale","kill"} -> 5 [] OTHER -> 0
        new == IF status=0 THEN old.rows ELSE
               [old.rows EXCEPT ![i].status=status,![i].final=e.at,![i].source=source,
                   ![i].price=IF x="stall" THEN 102 ELSE IF hit THEN 120 ELSE 0,
                   ![i].id=IF hit THEN 2+old.fills ELSE 0,
                   ![i].dispatch=IF hit THEN f.dispatch ELSE 0,
                   ![i].observed=IF hit THEN f.observed ELSE 0,
                   ![i].applied=IF hit THEN f.applied ELSE 0]
        funded == Len(v.rows)-v.pending+1
    IN /\ v.rows=new
       /\ v.pending=old.pending+(IF status=0 THEN 0 ELSE 1)
       /\ m=(IF x \in {"fired","lease"} THEN [lease |-> 0,fired |-> e.at] ELSE c.memory.maker)
       /\ v.revision=old.revision+(IF x="none" THEN 0 ELSE 1)
       /\ v.revision=Len(n.history)
       /\ v.fills=old.fills+(IF hit THEN 1 ELSE 0)
       /\ v.held=funded*1201200 /\ v.free+v.held+v.fills*1001000=Cash
       /\ v.bought=v.fills*1000000 /\ v.bought+v.makerBase=Cash
       /\ v.makerQuote=v.fills*999500 /\ v.vault=v.fills*750 /\ v.treasury=v.fills*750
       /\ v.free+v.held+v.makerQuote+v.vault+v.treasury=Cash
       /\ n.memory.ledgers=c.memory.ledgers
       /\ (x="none" => n=c)

Event(t,op,x,reply) == [at |-> t,op |-> op,effect |-> x,reply |-> reply,mode |-> "normal"]
E(t,op,x) == Event(t,op,x,0)
Mode(e,mode) == [e EXCEPT !.mode=mode]
Case(tag,p,path) == [tag |-> tag,p |-> p,path |-> path]
\* Three start offsets in order, through the stall boundary. One ns per
\* subsequent update. The answer table is cross-checked against the JS.
Winners == {
    << <<"P","S","C">>, <<"fresh","fresh","fresh">> >>,
    << <<"P","C","S">>, <<"cancel","cancel","cancel">> >>,
    << <<"S","P","C">>, <<"cancel","stall","stall">> >>,
    << <<"S","C","P">>, <<"cancel","stall","stall">> >>,
    << <<"C","P","S">>, <<"fresh","cancel","cancel">> >>,
    << <<"C","S","P">>, <<"stall","cancel","cancel">> >> }
Race(w,j) ==
    LET ops == w[1]
        answer == w[2][j]
        first == Stall-2+j
        want == IF answer="cancel" THEN "C" ELSE "S"
        win == CHOOSE i \in 1..3 : ops[i]=want
        code(i) == IF ops[i]#"C" THEN 0
                   ELSE IF j=1 /\ i=1 THEN 14 ELSE IF win<i THEN 13 ELSE 0
        events == [i \in 1..3 |-> Event(first+i-1,ops[i],IF i=win THEN answer ELSE "none",code(i))]
    IN Case("race",Base,events \o <<E(first+3,"S","none")>>)
Deadline(j) == Case("hard", [Base EXCEPT !.dispatch=Born+18*Sec],
                      <<E(Born+18*Sec+5,"P","none"),
                        E(Hard-2+j,"S",IF j=1 THEN "fresh" ELSE "expired")>>)
Stale(j) == Case("age",[Quiet EXCEPT !.old=Born-164*Sec],
                     <<E(Born+16*Sec-2+j,"S",IF j=3 THEN "stale" ELSE "stall")>>)
Fixed == {
    Case("legacy",[Quiet EXCEPT !.deadline=Stall,!.legacy=TRUE],<<E(Stall,"S","legacy")>>),
    Case("lease",[Base EXCEPT !.lease=Stall],
         <<E(Stall-1,"P","none"),Event(Stall-1,"conflict","none",10),E(Stall,"S","lease")>>),
    Case("leaseEarly",[Quiet EXCEPT !.lease=Born+5*Sec],
         <<E(Born+5*Sec,"T","lease"),E(Stall,"S","none")>>),
    Case("pause",Quiet,<<E(Stall,"pause","pause")>>),
    Case("reset",Quiet,<<E(Stall,"rotate","none"),E(Stall+1,"S","reset")>>),
    Case("queue",[Quiet EXCEPT !.count=2],
         <<E(Stall-1,"S","none"),Event(Stall,"Q","none",7),Event(Stall+1,"I","none",7),
           E(Stall+2,"S","stall"),E(Stall+3,"Q","none"),E(Stall+Sec,"S","stall")>>),
    Case("timer",[Quiet EXCEPT !.deadline=Born+60*Sec,!.lease=Born+25*Sec],
         <<E(Stall-Sec,"T","none"),E(Stall,"T","stall"),E(Born+25*Sec,"T","fired")>>),
    Case("fokWait",Fok,<<E(Stall,"S","kill"),E(Stall+1,"P","none"),E(Stall+2,"S","none")>>),
    Case("fokFresh",Fok,<<E(Stall,"P","none"),E(Stall+1,"S","freshFok")>>),
    Case("equal",[Quiet EXCEPT !.old=Born+Sec],<<E(Stall-1,"S","none"),E(Stall,"S","stall")>>),
    Case("trap",Quiet,<<Mode(E(Stall,"T","none"),"trap"),E(Stall+1,"T","none"),E(Stall+2,"S","stall")>>),
    Case("lost",Quiet,<<Mode(E(Stall,"S","stall"),"lost"),E(Stall+1,"retry","none"),
                        Event(Stall+2,"conflict","none",10),Event(Stall+3,"C","none",13),
                        E(Stall+4,"S","none")>>)}
Paths == Fixed \cup {Race(w,j) : w \in Winners, j \in 1..3}
               \cup {Deadline(j) : j \in 1..3} \cup {Stale(j) : j \in 1..3}
Init ==
    \E k \in Paths :
        LET m == Initial(k.p)
        IN s=[course |-> k, pc |-> 0, clock |-> C!Start({"venue"},Born),
              feed |-> Prior(k.p), chain |-> R!Start(m),
              task |-> T!SetTimer(T!New,Wake(m)).state, ok |-> TRUE]
Step ==
    /\ s.pc<Len(s.course.path)
    /\ LET e == s.course.path[s.pc+1]
           p == s.course.p
           clock == IF e.at=C!Now(s.clock,"venue") THEN s.clock ELSE C!Advance(s.clock,"venue",e.at)
           result == Turn(s.chain,s.feed,s.task,e,C!Now(clock,"venue"),p)
       IN s'=[s EXCEPT !.pc=@+1,!.chain=result.chain,!.feed=result.feed,!.task=result.task,!.clock=clock,
                        !.ok=@ /\ result.ok /\ Exact(s.chain,result.chain,s.feed,e)
                               /\ R!Replays(Initial(p),Owners,Reduce,result.chain)]
Next == Step \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
StallPolicySafety == s.ok
Done(tag) == s.course.tag=tag /\ s.pc=Len(s.course.path)
First == s.chain.memory.venue.rows[1]
NeverFresh == ~(Done("race") /\ First.source=1 /\ First.final=Stall)
NeverStall == ~(Done("race") /\ First.source=3 /\ First.final=Stall)
NeverCancel == ~(Done("race") /\ First.status=52 /\ First.final=Stall)
NeverRefusal == ~(Done("race") /\ s.course.path[1].reply=14 /\ First.source=3)
NeverDeadline == ~(Done("hard") /\ First.status=53 /\ First.final=Hard)
NeverLease == ~(Done("leaseEarly") /\ First.status=54)
NeverStale == ~(Done("age") /\ First.status=57)
NeverTail == ~(Done("queue") /\ s.chain.memory.venue.fills=2)
NeverTimer == ~(Done("timer") /\ First.source=3 /\ s.chain.memory.maker.fired=Born+25*Sec)
NeverFok == ~(Done("fokFresh") /\ First.status=34)
NeverFokKill == ~(Done("fokWait") /\ First.status=35 /\ First.id=0)
NeverTrapRetry == ~(Done("trap") /\ First.final=Stall+2)
===============================================================================
