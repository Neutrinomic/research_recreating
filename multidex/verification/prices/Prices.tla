----------------------------- MODULE Prices ------------------------------
EXTENDS Naturals, Sequences, FiniteSets
IC == INSTANCE ICRules
I == INSTANCE ICIngress
C == INSTANCE ICClock
T == INSTANCE ICSystemTasks
Q == INSTANCE ICQuery
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* Each input is an authenticated IC message, one timer execution or a
\* public query. Times are exchange-local seconds. 0 denotes no receipt.
Markets == 1..4
Slots == 0..7
Controller == 99
Publishers == [j \in 0..8 |-> j+1]
Invalid == {0, Controller, 100, 101} \* anonymous, controller, venue, management
Valid(p) ==
    /\ DOMAIN p = 0..8
    /\ Cardinality({p[j] : j \in 0..8}) = 9 \/ Fault = "alias"
    /\ (\A j \in 0..8 : p[j] \notin Invalid) \/ Fault = "anonymous"

Min(a) == CHOOSE t \in a : \A u \in a : t <= u
Empty == [round |-> 0, dispatch |-> 0, observed |-> 0, applied |-> 0]
Market == [rows |-> <<>>, marks |-> <<>>]
Store(e,p) == [epoch |-> e, publishers |-> p, feeds |-> [a \in Markets |-> Market]]
\* Outside the price Store. A mark confers no capabilities.
Economy == [balances |-> <<25,2>>, reserved |-> 20, grants |-> {}, trades |-> 2,
            journal |-> <<1,2>>, work |-> <<7>>]
NewRound(t) ==
    [dispatch |-> t, data |-> [j \in Slots |-> [at |-> 0, value |-> "missing"]],
     reason |-> "open", outcome |-> "none", decision |-> {}, observed |-> 0, closed |-> 0]
Seen(r) == {j \in Slots : r.data[j].at > 0}
Live(f) == {i \in DOMAIN f.rows : f.rows[i].reason = "open"}
Latest(f) == IF f.marks = <<>> THEN Empty ELSE f.marks[Len(f.marks)]
Alive(r,t) == t < r.dispatch + 120 \/ (Fault = "expiry" /\ t = r.dispatch + 120)
Due(r,t) == t >= r.dispatch + (IF Fault = "inclusive" THEN 9 ELSE 8)
\* Positive samples are abstracted to surviving or trimmed. A failed
\* adapter still consumes its one slot. No anchor, jump or spread veto in
\* the passing fixtures. "wide" survives but fails the spread predicate.
Good(r) == {j \in Seen(r) : r.data[j].value \in {"good","wide"}}
Quality(r) ==
    /\ Cardinality(Good(r)) >= (IF Fault = "weak" THEN 2 ELSE 3)
    /\ (\A j \in Good(r) : r.data[j].value # "wide") \/ Fault = "spread"
Observation(r,t) ==
    LET positive == {j \in Seen(r) : r.data[j].value # "fail"}
        used == IF Fault = "trim" THEN Good(r) ELSE positive
    IN IF used = {} THEN t ELSE Min({r.data[j].at : j \in used})

Seal(f,i,t,why) ==
    LET r == f.rows[i]
        m == Latest(f)
        obs == Observation(r,t)
        fresh == /\ r.dispatch > m.dispatch \/ Fault = "older"
                 /\ obs > m.observed \/ Fault = "observation"
        outcome == CASE why = "abandon" -> "abandoned"
                     [] ~fresh -> "stale"
                     [] ~Quality(r) -> "weak"
                     [] OTHER -> "published"
        row == [r EXCEPT !.reason = why, !.closed = t, !.decision = Seen(r),
                         !.observed = obs, !.outcome = outcome]
        mark == [round |-> i, dispatch |-> r.dispatch, observed |-> obs,
                 applied |-> IF Fault = "applied" THEN obs ELSE t]
    IN [f EXCEPT !.rows[i] = row,
          !.marks = IF outcome = "published" THEN Append(@, mark) ELSE @]
Timeout(f,i,t) ==
    IF i \notin Live(f) THEN f
    ELSE LET r == f.rows[i]
         IN IF t >= r.dispatch + (IF Fault = "abandon" THEN 17 ELSE 16)
            THEN Seal(f,i,t,"abandon")
            ELSE IF Due(r,t) THEN Seal(f,i,t,"timeout") ELSE f
\* At most two live IDs per market. Close older before newer.
SweepMarket(f,t) ==
    LET ids == Live(f)
    IN IF ids = {} THEN f
       ELSE LET a == Min(ids)
                one == Timeout(f,a,t)
            IN IF Cardinality(ids) = 1 \/ Fault = "skipSecond" THEN one
               ELSE Timeout(one,Min(ids \ {a}),t)
Sweep(d,t) ==
    [d EXCEPT !.feeds = [a \in Markets |-> SweepMarket(d.feeds[a],t)]]
Alarm(d) ==
    LET deadlines == UNION {{d.feeds[a].rows[i].dispatch + 8 : i \in Live(d.feeds[a])}
                             : a \in Markets}
    IN IF deadlines = {} THEN 0 ELSE Min(deadlines)

\* Seal at the timeout boundary before taking a late diagnostic sample.
Record(f,e,t) ==
    LET i == e.id
        closed == Timeout(f,i,t)
        g == [closed EXCEPT !.rows[i].data[e.slot] = [at |-> t, value |-> e.value]]
        r == g.rows[i]
        full == Cardinality(Seen(r)) = 8
        quorum == Cardinality(Good(r)) >= (IF Fault = "four" THEN 4 ELSE 5) /\ Quality(r)
    IN IF r.reason # "open" /\ Fault # "late" THEN g
       ELSE IF full /\ Fault # "all" THEN Seal(g,i,t,"all")
       ELSE IF quorum THEN Seal(g,i,t,"quorum") ELSE g

Result(d,c) == [store |-> d, code |-> c]
SetFeed(d,a,f) == Result([d EXCEPT !.feeds[a] = f],0)
Configure(d,e) ==
    IF ~Valid(e.value) THEN Result(d,5)
    ELSE IF e.epoch = d.epoch THEN Result(d,IF d.publishers = e.value THEN 0 ELSE 10)
    ELSE IF e.epoch # d.epoch + 1 THEN Result(d,10)
    ELSE Result(IF Fault = "carry" THEN [d EXCEPT !.epoch = e.epoch, !.publishers = e.value]
                ELSE Store(e.epoch,e.value),0)
Begin(d,f,e,t) ==
    LET n == Len(f.rows)
    IN IF e.id \in 1..n THEN Result(d,IF Alive(f.rows[e.id],t) THEN 0 ELSE 8)
       ELSE IF e.id # n + 1 /\ Fault # "skip" THEN Result(d,10)
       ELSE IF n > 0 /\ t < f.rows[n].dispatch + 1 /\ Fault # "pace" THEN Result(d,7)
       ELSE IF Cardinality(Live(f)) >= 2 /\ Fault # "third" THEN Result(d,7)
       ELSE SetFeed(d,e.asset,[f EXCEPT !.rows = Append(@,NewRound(t))])
Apply(d,e,t) ==
    LET f == d.feeds[e.asset]
    IN CASE e.op \in {"configure","begin"} /\ e.who # Controller /\ Fault # "controller"
                 -> Result(d,1)
         [] OTHER ->
         IF e.op = "configure" THEN Configure(d,e)
         ELSE IF (e.epoch # d.epoch \/ d.epoch = 0) /\ Fault # "epoch" THEN Result(d,10)
         ELSE IF e.op = "begin" THEN Begin(d,f,e,t)
         ELSE IF e.id \notin DOMAIN f.rows THEN Result(d,8)
         ELSE LET r == f.rows[e.id]
              IN IF ~Alive(r,t) THEN Result(d,8)
                 ELSE IF e.op = "finish" THEN
                      IF r.reason = "open" /\ ~Due(r,t) THEN Result(d,12)
                      ELSE SetFeed(d,e.asset,Timeout(f,e.id,t))
                 ELSE IF e.slot \notin Slots THEN Result(d,5)
                 ELSE IF d.publishers[e.slot] # e.who /\ Fault # "reporter" THEN Result(d,1)
                 ELSE IF e.slot \in Seen(r) /\ Fault # "duplicate" THEN
                       Result(d, IF r.data[e.slot].value = e.value THEN 0 ELSE 10)
                 ELSE SetFeed(d,e.asset,Record(f,e,t))

Update(d,sys,e,t) ==
    LET m == I!Start(I!Receive(I!Entry(1000),t),t)
        p == Apply(d,e,t)
        ok == ~e.trap \/ Fault = "rollback"
        next == IC!Commit(d,p.store,ok,TRUE)
        timer == T!SetTimer(sys,Alarm(next)).state
        reply == I!Respond(m,t,IF e.trap THEN "rejected" ELSE "replied",p.code)
    IN [d |-> next, sys |-> IC!Commit(sys,timer,ok,TRUE), calls |-> {},
        code |-> IF reply.status = "rejected" THEN 77 ELSE reply.payload]
Timer(d,sys,e,t) ==
    LET entry == T!Enter(sys,"timer")
        proposal == Sweep(d,t)
        armed == T!SetTimer(entry,IF Fault = "rearm" THEN 0 ELSE Alarm(proposal)).state
        result == T!Finish(entry,armed,d,proposal,{},~e.trap,TRUE,FALSE)
    IN [d |-> result.app, sys |-> result.state, calls |-> result.calls,
        code |-> IF "timer" \in T!Eligible(sys,{"timer"},t,TRUE,TRUE) THEN 0 ELSE 12]
Query(d,sys,e,t) ==
    LET q == Q!Enter("Spec",[venue |-> Q!Image(1,TRUE,d)],"query","venue","guest","ordinary")
        f == q.work.feeds[e.asset]
        visible == IF e.id \in DOMAIN f.rows THEN Alive(f.rows[e.id],t) ELSE FALSE
    IN [d |-> IF Fault = "query" THEN Sweep(q.work,t) ELSE d,
        sys |-> sys, calls |-> {}, code |-> IF visible THEN 0 ELSE 8]

Event(op,t,id,want) ==
    [op |-> op, at |-> t, id |-> id, who |-> Controller, slot |-> 0,
     asset |-> 1, epoch |-> 1, value |-> Publishers, want |-> want, trap |-> FALSE]
Reject(e,c) == [e EXCEPT !.want = c]
As(e,p) == [e EXCEPT !.who = p]
Config == Event("configure",1,0,0)
Start(t,i) == Event("begin",t,i,0)
Report(t,i,j,v) == [Event("report",t,i,0) EXCEPT !.who = j+1, !.slot = j, !.value = v]
Batch(t,i,a,b,v) == [k \in 1..(b-a+1) |-> Report(t,i,a+k-1,v)]
Many(t,i,n) == Batch(t,i,0,n-1,"good")
Finish(t) == As(Event("finish",t,1,0),50)
Tick(t) == Event("timer",t,0,0)
Read(t,c) == Event("query",t,1,c)
Open == <<Config,Start(10,1)>>
Both == Append(Open,Start(11,2))
Ready == Open \o Many(11,1,3)
AllStart(t,i) == [a \in Markets |-> [Start(t,i) EXCEPT !.asset = a]]
Eight == <<Config>> \o AllStart(10,1) \o AllStart(11,2)
Cases == {"config","auth","pace","early","eight","wide","timeout","edge","finish",
          "delay","abandon","retention","both","stale","equal","ordered","rotate",
          "multi","lateTimer","timerTrap","trap","race"}
Script(k) ==
    CASE k = "race" -> Both
      [] k = "config" ->
        <<Reject(As(Config,50),1),Reject([Config EXCEPT !.value[1] = 0],5),
          Reject([Config EXCEPT !.value[8] = 1],5),Reject([Config EXCEPT !.epoch = 2],10),
          Config,Config,Reject([Config EXCEPT !.value[1] = 42],10)>>
      [] k = "auth" ->
        <<Config,Reject(As(Start(10,1),50),1),Start(10,1),
          Reject(As(Report(11,1,0,"good"),2),1),Reject(As(Report(11,1,0,"good"),0),1),
          Reject(Report(11,1,8,"good"),5),Report(11,1,0,"good"),
          Report(12,1,0,"good"),Reject(Report(13,1,0,"fail"),10)>>
      [] k = "pace" ->
        Open \o <<Start(10,1),Reject(Start(10,2),7),Reject(Start(11,3),10),
                  Start(11,2),Reject(Start(12,3),7),Tick(18),Start(18,3)>>
      [] k = "early" ->
        Open \o <<Report(11,1,0,"trim")>> \o Batch(12,1,1,4,"good")
        \o <<Report(14,1,5,"good"),Report(15,1,6,"good"),Report(16,1,7,"good")>>
      [] k = "eight" ->
        Ready \o Batch(12,1,3,7,"fail")
      [] k = "wide" ->
        Open \o Batch(11,1,0,4,"wide") \o <<Tick(18)>>
      [] k = "timeout" -> Ready \o <<Read(18,0),Report(18,1,3,"good"),Finish(19)>>
      [] k = "edge" -> Open \o Many(11,1,2) \o <<Report(18,1,2,"good")>>
      [] k = "finish" -> Ready \o <<Reject(Finish(17),12),Finish(18),Finish(18)>>
      [] k = "delay" -> Ready \o <<Tick(25)>>
      [] k = "abandon" -> Ready \o <<Tick(26),Report(27,1,3,"good")>>
      [] k = "retention" ->
        Ready \o <<Tick(18),Read(129,0),Report(129,1,3,"good"),Read(130,8),
                   Reject(Report(130,1,4,"good"),8),Reject(Start(130,1),8)>>
      [] k = "both" -> Both \o Many(12,2,5) \o Many(13,1,5)
      [] k = "stale" -> Both \o <<Report(11,2,0,"good")>> \o Many(12,1,5)
                           \o Batch(13,2,1,4,"good")
      [] k = "equal" -> Both \o Many(12,1,5) \o Many(12,2,5)
      [] k = "ordered" -> Both \o Many(12,1,5) \o Many(13,2,5)
      [] k = "rotate" ->
        Both \o Many(12,1,5) \o
        <<[Config EXCEPT !.epoch = 2, !.at = 13],
          [Start(14,1) EXCEPT !.epoch = 2],Reject(Report(15,1,0,"good"),10),
          [Report(16,1,0,"good") EXCEPT !.epoch = 2]>>
      [] k = "multi" -> Eight \o <<Tick(18),Tick(19)>>
      [] k = "lateTimer" -> Eight \o <<Tick(27)>>
      [] k = "timerTrap" -> Ready \o <<[Tick(18) EXCEPT !.trap = TRUE],Finish(19)>>
      [] k = "trap" ->
        Open \o Many(11,1,4) \o <<[Report(12,1,4,"good") EXCEPT !.trap = TRUE, !.want = 77],
                                  Report(13,1,4,"good")>>

\* Independent conditions on each transition and the fixture endpoints.
SafeFeed(f) ==
    /\ Cardinality(Live(f)) <= 2
    /\ \A i \in 2..Len(f.rows) : f.rows[i].dispatch > f.rows[i-1].dispatch
    /\ \A i \in DOMAIN f.marks :
          LET m == f.marks[i]
              r == f.rows[m.round]
              prev == IF i = 1 THEN Empty ELSE f.marks[i-1]
          IN /\ m.dispatch > prev.dispatch /\ m.observed > prev.observed
             /\ m.dispatch = r.dispatch /\ m.observed = r.observed /\ m.applied = r.closed
             /\ m.dispatch <= m.observed /\ m.observed <= m.applied
             /\ r.outcome = "published" /\ r.reason \notin {"abandon","open"}
    /\ \A i \in DOMAIN f.rows :
          LET r == f.rows[i]
          IN /\ r.decision \subseteq Seen(r)
             /\ (r.reason = "open") = (r.closed = 0)
             /\ (r.reason = "quorum" => Cardinality(r.decision) >= 5)
             /\ (r.reason = "all" => r.decision = Slots)
             /\ (r.reason = "timeout" => r.closed >= r.dispatch+8 /\ r.closed < r.dispatch+16)
             /\ (r.reason = "abandon" => r.closed >= r.dispatch+16)
             /\ \A j \in Seen(r) : r.data[j].at >= r.dispatch /\ r.data[j].at < r.dispatch+120
Immutable(old,new) ==
    \A a \in Markets :
       LET f == old.feeds[a]
           g == new.feeds[a]
       IN \A i \in DOMAIN f.rows :
            LET r == f.rows[i]
                p == g.rows[i]
            IN /\ \A j \in Seen(r) : p.data[j] = r.data[j]
               /\ r.reason # "open" => [p EXCEPT !.data = r.data] = r
CheckEnd(k,d) ==
    LET f == d.feeds[1]
        m == Latest(f)
    IN IF k = "config" THEN d.publishers = Publishers /\ d.epoch = 1
       ELSE LET r == f.rows[1]
                timeout == r.reason = "timeout" /\ r.decision = 0..2
                           /\ m.observed = 11 /\ m.dispatch = 10
            IN CASE k = "auth" -> Seen(r) = {0} /\ r.data[0].at = 11
               [] k = "pace" -> Live(f) = {2,3} /\ r.reason = "timeout" /\ r.observed = 18
               [] k = "early" -> r.reason = "quorum" /\ r.decision = 0..5 /\ Seen(r) = Slots
                                  /\ m.observed = 11 /\ m.applied = 14 /\ Len(f.marks) = 1
               [] k = "eight" -> r.reason = "all" /\ m.applied = 12
               [] k = "wide" -> r.reason = "timeout" /\ r.outcome = "weak" /\ m = Empty
               [] k \in {"timeout","retention"} -> timeout /\ m.applied = 18 /\ Seen(r) = 0..3
               [] k = "edge" -> r.decision = {0,1} /\ r.outcome = "weak" /\ m = Empty
               [] k = "finish" -> timeout /\ m.applied = 18
               [] k = "delay" -> timeout /\ m.applied = 25
               [] k = "abandon" -> r.reason = "abandon" /\ r.outcome = "abandoned" /\ m = Empty
               [] k = "both" -> m.round = 2 /\ r.outcome = "stale" /\ r.observed > m.observed
               [] k \in {"stale","equal"} -> m.round = 1 /\ f.rows[2].outcome = "stale"
               [] k = "ordered" -> Len(f.marks) = 2 /\ m.round = 2 /\ m.observed = 13
               [] k = "rotate" -> d.epoch = 2 /\ m = Empty /\ Len(f.rows) = 1 /\ r.data[0].at = 16
               [] k \in {"multi","lateTimer"} ->
                     \A a \in Markets : \A i \in 1..2 :
                        d.feeds[a].rows[i].reason = IF k = "multi" THEN "timeout" ELSE "abandon"
               [] k = "timerTrap" -> timeout /\ m.applied = 19
               [] k = "trap" -> m.applied = 13 /\ r.data[4].at = 13

\* All 10 choose 5 interleavings. Each round sees slots 0 to 4 in
\* order. Two messages can share a timestamp. Record input order as a
\* ghost for the independent endpoint oracle, including same-clock ties.
Length(k) == IF k = "race" THEN 13 ELSE Len(Script(k))
Count(order,i) == Cardinality({n \in DOMAIN order : order[n] = i})
Options ==
    IF s.course # "race" \/ s.pc < 3 THEN {Script(s.course)[s.pc+1]}
    ELSE {Report(12 + (Len(s.order) \div 2),i,Count(s.order,i),"good") :
          i \in {j \in 1..2 : Count(s.order,j) < 5}}
RaceEnd(order,f) ==
    LET positions(i) == {n \in DOMAIN order : order[n] = i}
        first == 3 - order[10]
        observed(i) == 12 + ((Min(positions(i)) - 1) \div 2)
        both == first = 1 /\ observed(2) > observed(1)
    IN /\ Len(f.marks) = (IF both THEN 2 ELSE 1)
       /\ f.marks[1].round = first
       /\ Latest(f).round = (IF both THEN 2 ELSE first)
       /\ \A i \in 1..2 :
            /\ Count(order,i) = 5
            /\ f.rows[i].observed = observed(i)
            /\ f.rows[i].reason = "quorum"
            /\ f.rows[i].outcome = (IF both \/ i = first THEN "published" ELSE "stale")

Init == \E k \in Cases :
    s = [course |-> k, order |-> <<>>, pc |-> 0, clock |-> C!Start({"venue"},0), d |-> Store(0,<<>>),
         sys |-> T!New, economy |-> Economy, ok |-> TRUE]
Step ==
    /\ s.pc < Length(s.course)
    /\ \E e \in Options :
       LET order == IF s.course = "race" /\ s.pc >= 3 THEN Append(s.order,e.id) ELSE s.order
           clock == IF e.at = C!Now(s.clock,"venue") THEN s.clock
                    ELSE C!Advance(s.clock,"venue",e.at)
           t == C!Now(clock,"venue")
           x == CASE e.op = "timer" -> Timer(s.d,s.sys,e,t)
                  [] e.op = "query" -> Query(s.d,s.sys,e,t)
                  [] OTHER -> Update(s.d,s.sys,e,t)
           econ == IF Fault = "trade" /\ Latest(x.d.feeds[1]) # Empty
                   THEN [s.economy EXCEPT !.grants = {1}] ELSE s.economy
           ok == /\ x.code = e.want /\ x.calls = {}
                 /\ e.op = "query" \/ e.trap \/ e.want # 0 => s.d = x.d
                 /\ x.d.epoch = s.d.epoch => Immutable(s.d,x.d)
                 /\ x.sys.timer = (IF e.op = "timer" /\ e.trap THEN 0 ELSE Alarm(x.d))
       IN s' = [s EXCEPT !.pc = @+1, !.order = order, !.clock = clock, !.sys = x.sys, !.d = x.d,
                         !.economy = econ, !.ok = ok]
Next == Step \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Done(k) == s.course = k /\ s.pc = Length(k)
PricesSafety ==
    /\ s.ok /\ s.economy = Economy
    /\ \A a \in Markets : SafeFeed(s.d.feeds[a])
    /\ Done(s.course) => IF s.course = "race" THEN RaceEnd(s.order,s.d.feeds[1])
                          ELSE CheckEnd(s.course,s.d)

NeverConfig == ~Done("config")
NeverAuth == ~Done("auth")
NeverPace == ~Done("pace")
NeverEarly == ~Done("early")
NeverAll == ~Done("eight")
NeverWide == ~Done("wide")
NeverTimeout == ~Done("timeout")
NeverEdge == ~Done("edge")
NeverFinish == ~Done("finish")
NeverDelay == ~Done("delay")
NeverAbandon == ~Done("abandon")
NeverRetention == ~Done("retention")
NeverOldDispatch == ~Done("both")
NeverOldObservation == ~Done("stale")
NeverEqualObservation == ~Done("equal")
NeverOrdered == ~Done("ordered")
NeverRotate == ~Done("rotate")
NeverMulti == ~Done("multi")
NeverLateTimer == ~Done("lateTimer")
NeverTimerTrap == ~Done("timerTrap")
NeverTrap == ~Done("trap")
NeverRaceBoth == ~(Done("race") /\ Len(s.d.feeds[1].marks) = 2)
NeverRaceOvertake == ~(Done("race") /\ s.d.feeds[1].marks[1].round = 2)
=============================================================================
