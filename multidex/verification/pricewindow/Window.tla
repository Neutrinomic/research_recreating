------------------------------ MODULE Window -----------------------------
EXTENDS Naturals, Sequences, FiniteSets
IC == INSTANCE ICRules
I == INSTANCE ICIngress
C == INSTANCE ICClock
T == INSTANCE ICSystemTasks
Q == INSTANCE ICQuery
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* One market, full 120 physical cells. A row is <<epoch, id, dispatch,
\* sealed>>. The live index holds its own copies of id and dispatch.
Width == 120
Cell(i) == 1 + (i % Width)
Key(i) == 1 + (i % (IF Fault = "short" THEN 119 ELSE Width))
Blank == <<0,0,0,FALSE>>
Fresh(epoch,ring) ==
    [epoch |-> epoch, last |-> 0, latest |-> 0, active |-> <<>>, ring |-> ring,
     observed |-> 0, accepted |-> 0, payments |-> 0]
Initial == Fresh(1,[j \in 1..Width |-> Blank])
Min(a) == CHOOSE t \in a : \A u \in a : t <= u
At(d,i) == d.ring[Key(i)]
Visible(d,i,t) ==
    LET row == At(d,i)
    IN /\ row[2] = i \/ Fault = "id"
       /\ row[1] = d.epoch \/ Fault = "rowEpoch"
       /\ row[3] <= t /\ t < row[3]+Width+(IF Fault = "readEquality" THEN 1 ELSE 0)
Read(d,i,t) == IF Visible(d,i,t) THEN 0 ELSE 8
Ids(d) == {d.active[k][1] : k \in DOMAIN d.active}
Alarm(d) == IF d.active = <<>> THEN 0 ELSE d.active[1][2]+8
Result(d,c) == [d |-> d, code |-> c]

\* Clean up the independent active index BEFORE testing for room.
\* A forgotten row can stay in physical storage but cannot be observed.
Forget(a,t) ==
    CASE Fault = "skip" -> a
      [] Fault = "firstOnly" ->
          IF a # <<>> /\ t >= a[1][2]+Width THEN Tail(a) ELSE a
      [] OTHER -> SelectSeq(a,LAMBDA p :
                   t < p[2] + (CASE Fault = "strict" -> 121
                                [] Fault = "early" -> 119
                                [] OTHER -> Width))
Begin(d,i,t) ==
    LET keep == Forget(d.active,t)
        full == Len(IF Fault = "before" THEN d.active ELSE keep) >= 2
        deleted == Len(keep) < Len(d.active)
    IN IF i <= d.latest THEN Result(d,Read(d,i,t))
       ELSE IF i # d.latest+1 /\ Fault # "sequence" THEN Result(d,10)
       ELSE IF d.latest > 0 /\ t < d.last+1 /\ Fault # "cadence" THEN Result(d,7)
       ELSE IF full THEN Result(d,7)
       ELSE Result([d EXCEPT !.last = t, !.latest = i, !.active = Append(keep,<<i,t>>),
                  !.ring[Key(i)] = <<d.epoch,i,t,FALSE>>,
                  !.observed = IF deleted /\ Fault = "observe" THEN t ELSE @,
                  !.payments = IF deleted /\ Fault = "pay" THEN @+1 ELSE @],0)
Seal(d,i,t,quorum) ==
    [d EXCEPT !.active = SelectSeq(@,LAMBDA p : p[1] # i),
              !.ring[Key(i)][4] = TRUE,
              !.observed = IF quorum THEN t ELSE @,
              !.accepted = IF quorum THEN @+1 ELSE @]
\* Quorum represents an authorized final report with four prior survivors.
\* Only immediate successful quorums and denied reports appear here.
Report(d,i,t) ==
    IF ~Visible(d,i,t) THEN Result(d,8)
    ELSE IF At(d,i)[4] THEN Result(d,0)
    ELSE Result(Seal(d,i,t,TRUE),0)
Drive(d,t) ==
    IF d.active = <<>> THEN d
    ELSE LET head == d.active[1]
             row == At(d,head[1])
         IN IF t >= head[2]+8 /\ row[1] = d.epoch /\ row[2] = head[1]
            THEN Seal(d,head[1],t,FALSE) ELSE d
Wake(d,t,queued) ==
    LET current == Drive(Drive(d,t),t)
    IN IF Fault = "resurrect" /\ queued # 0
       THEN [current EXCEPT !.active = Append(@,<<queued,t>>)]
       ELSE current

Event(op,i,t,c) == [op |-> op, id |-> i, at |-> t, want |-> c, epoch |-> 1, trap |-> FALSE]
Open(i,t) == Event("begin",i,t,0)
Close(i,t) == Event("report",i,t,0)
Look(i,t,c) == Event("read",i,t,c)
Fail(e,c) == [e EXCEPT !.want = c]
New(e) == [e EXCEPT !.epoch = 2]
Trap(e) == [e EXCEPT !.trap = TRUE, !.want = 77]
Schedule(t) == Event("schedule",0,t,0)
Fire(t) == Event("timer",0,t,0)
Pair == <<Open(1,1),Open(2,2)>>
\* 239 distinct updates open round 1 and cycle 2..120 through the
\* second live position. No timer execution interrupts that prefix.
Wrap(n) ==
    IF n = 1 THEN Open(1,1)
    ELSE IF n % 2 = 0 THEN Open((n \div 2)+1,(n \div 2)+1)
    ELSE Close((n+1) \div 2,(n+1) \div 2)
Cases == {"wrap","stagger","both","boundary","epoch","trap","timer","late"}
Suffix(k) ==
    CASE k = "wrap" ->
       <<Look(1,120,0),Look(2,120,0),Schedule(121),Look(1,121,8),
         Fail(Close(1,121),8),Open(121,121),Look(1,121,8),Fail(Close(1,121),8),
         Fail(Open(1,121),8),Look(2,121,0),Look(121,121,0),Fire(121),Fire(129)>>
      [] k = "stagger" -> Pair \o
       <<Fail(Open(3,120),7),Open(3,121),Look(1,121,8),Look(2,121,0),Open(4,122),Look(2,122,8)>>
      [] k = "both" -> Pair \o <<Open(3,122),Open(4,123),Look(1,123,8),Look(2,123,8)>>
      [] k = "boundary" ->
       <<Open(1,1),Fail(Open(2,1),7),Fail(Open(3,2),10),Open(1,120),Look(1,120,0),
         Look(1,121,8),Fail(Open(1,121),8),Fail(Close(1,121),8),Open(2,121)>>
      [] k = "epoch" -> Pair \o
       <<Schedule(9),New(Event("rotate",0,9,0)),New(Look(1,9,8)),
         New(Fail(Close(2,9),8)),New(Open(1,10)),Look(1,10,10),
         Fail(Close(1,10),10),New(Look(1,10,0)),Fire(10)>>
      [] k = "trap" -> Pair \o <<Trap(Open(3,122)),Open(3,122),Look(3,122,0)>>
      [] k = "timer" -> Pair \o <<Fire(9),Fire(10),Open(3,11)>>
      [] k = "late" -> Pair \o <<Fire(122),Look(1,122,8),Open(3,122)>>
Prefix(k) == IF k = "wrap" THEN 239 ELSE 0
Length(k) == Prefix(k)+Len(Suffix(k))
Message(k,n) == IF n <= Prefix(k) THEN Wrap(n) ELSE Suffix(k)[n-Prefix(k)]

Execute(d,sys,queued,e,t) ==
    LET m == I!Start(I!Receive(I!Entry(1000),t),t)
        p == CASE e.op = "rotate" -> Result(Fresh(e.epoch,d.ring),0)
               [] e.epoch # d.epoch /\ Fault # "epoch" -> Result(d,10)
               [] OTHER -> IF e.op = "begin" THEN Begin(d,e.id,t) ELSE Report(d,e.id,t)
        ok == ~e.trap \/ Fault = "trap"
        next == IC!Commit(d,p.d,ok,TRUE)
        timer == T!SetTimer(sys,Alarm(next)).state
        reply == I!Respond(m,t,IF e.trap THEN "rejected" ELSE "replied",p.code)
    IN [d |-> next, sys |-> IC!Commit(sys,timer,ok,TRUE), queued |-> queued,
        code |-> IF reply.status = "rejected" THEN 77 ELSE reply.payload, calls |-> {}]
Timer(d,sys,queued,t) ==
    LET entry == T!Enter(sys,"timer")
        proposal == Wake(d,t,queued)
        deadline == IF Fault = "alarm" /\ queued # 0 THEN 0 ELSE Alarm(proposal)
        armed == T!SetTimer(entry,deadline).state
        r == T!Finish(entry,armed,d,proposal,{},TRUE,TRUE,FALSE)
        offered == IF queued # 0 THEN T!Queued(sys,{"timer"},TRUE,TRUE)
                   ELSE T!Eligible(sys,{"timer"},t,TRUE,TRUE)
    IN [d |-> r.app, sys |-> r.state, queued |-> 0, calls |-> r.calls,
        code |-> IF "timer" \in offered THEN 0 ELSE 12]
ScheduleTurn(d,sys,t) ==
    LET ready == "timer" \in T!Eligible(sys,{"timer"},t,TRUE,TRUE)
    IN [d |-> d, sys |-> sys, queued |-> IF ready THEN d.active[1][1] ELSE 0,
        code |-> IF ready THEN 0 ELSE 12, calls |-> {}]
Query(d,sys,queued,e,t) ==
    LET q == Q!Enter("Spec",[venue |-> Q!Image(1,TRUE,d)],"query","venue","guest","ordinary")
    IN [d |-> d, sys |-> sys, queued |-> queued, calls |-> {},
        code |-> IF e.epoch # q.work.epoch THEN 10 ELSE Read(q.work,e.id,t)]

\* Check each successful admission against the old timestamps, independent
\* of the candidate filtering and without trusting its slot arithmetic.
Admission(old,d,i,t) ==
    LET active == old.active
        kept == {k \in DOMAIN active : t < active[k][2]+120}
        row == old.ring[Cell(i)]
    IN /\ i = old.latest+1 /\ t >= old.last+1
       /\ Ids(d) = {active[k][1] : k \in kept} \cup {i}
       /\ d.ring[Cell(i)] = <<old.epoch,i,t,FALSE>>
       /\ (row[1] = old.epoch => t >= row[3]+120)
       /\ d.observed = old.observed /\ d.accepted = old.accepted
       /\ d.payments = old.payments
       /\ \A j \in 1..120 : j = Cell(i) \/ old.ring[j] = d.ring[j]
Consistent(d) ==
    /\ Len(d.ring) = 120 /\ Len(d.active) <= 2 /\ d.payments = 0
    /\ Len(d.active) = Cardinality(Ids(d))
    /\ \A k \in DOMAIN d.active :
         LET a == d.active[k]
         IN /\ d.ring[Cell(a[1])] = <<d.epoch,a[1],a[2],FALSE>>
            /\ (k = 2 => a[1] > d.active[1][1] /\ a[2] > d.active[1][2])
Endpoint(k,d) ==
    CASE k = "wrap" -> d.latest = 121 /\ d.active = <<>> /\ d.accepted = 119
                       /\ d.observed = 120 /\ d.ring[Cell(121)] = <<1,121,121,TRUE>>
                       /\ \A i \in 2..120 : d.ring[Cell(i)] = <<1,i,i,TRUE>>
      [] k \in {"stagger","both"} -> Ids(d) = {3,4}
      [] k = "boundary" -> Ids(d) = {2}
      [] k = "epoch" -> d.epoch = 2 /\ d.active = << <<1,10>> >>
      [] OTHER -> Ids(d) = {3} /\ d.observed = 0 /\ d.accepted = 0

Init == \E k \in Cases :
    s = [course |-> k, pc |-> 0, clock |-> C!Start({"venue"},0), d |-> Initial,
         sys |-> T!New, queued |-> 0, ok |-> TRUE]
Step ==
    /\ s.pc < Length(s.course)
    /\ LET e == Message(s.course,s.pc+1)
           clock == IF e.at = C!Now(s.clock,"venue") THEN s.clock
                    ELSE C!Advance(s.clock,"venue",e.at)
           t == C!Now(clock,"venue")
           x == CASE e.op = "timer" -> Timer(s.d,s.sys,s.queued,t)
                  [] e.op = "schedule" -> ScheduleTurn(s.d,s.sys,t)
                  [] e.op = "read" -> Query(s.d,s.sys,s.queued,e,t)
                  [] OTHER -> Execute(s.d,s.sys,s.queued,e,t)
           ok == /\ e.want = x.code /\ x.calls = {} /\ x.sys.timer = Alarm(x.d)
                 /\ (e.want # 0 \/ e.op \in {"read","schedule"} => x.d = s.d /\ x.sys = s.sys)
                 /\ (e.op = "begin" /\ e.want = 0 /\ e.id > s.d.latest =>
                      Admission(s.d,x.d,e.id,t))
                 /\ (e.op = "begin" /\ e.id <= s.d.latest => x.d = s.d)
                 /\ (e.op = "timer" =>
                     /\ Ids(x.d) = {s.d.active[k][1] : k \in
                                      {j \in DOMAIN s.d.active : s.d.active[j][2]+8 > t}}
                     /\ x.d.observed = s.d.observed /\ x.d.accepted = s.d.accepted)
       IN s' = [s EXCEPT !.pc = @+1, !.clock = clock, !.sys = x.sys, !.d = x.d,
                         !.queued = x.queued, !.ok = ok]
Next == Step \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Done(k) == s.course = k /\ s.pc = Length(k)
WindowSafety ==
    /\ s.ok /\ Consistent(s.d)
    /\ Done(s.course) => Endpoint(s.course,s.d)

NeverWrap == ~Done("wrap")
NeverStagger == ~Done("stagger")
NeverBoth == ~Done("both")
NeverBoundary == ~Done("boundary")
NeverEpoch == ~Done("epoch")
NeverTrap == ~Done("trap")
NeverTimer == ~Done("timer")
NeverLate == ~Done("late")
==========================================================================
