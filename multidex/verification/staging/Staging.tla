------------------------------ MODULE Staging -------------------------------
EXTENDS Naturals, Sequences, FiniteSets
IC == INSTANCE ICRules
I == INSTANCE ICIngress
C == INSTANCE ICClock
R == INSTANCE Rechain
M == INSTANCE ICManagement
U == INSTANCE ICInstall
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* Clock embeds (second, nanosecond) as 3*second + rank, where the only
\* fractions exercised are {0, 1, 999999999} ns in rank order. Whole-second
\* additions commute with this embedding. Origin keeps all times positive.
\* One funded market, two independent customers using the
\* same private key. Prices and cash are measured in thousandths of quote.
Sec == 3
Origin == 200*Sec
At == 11*Sec
End == 26*Sec
Customers == 1..2
Owners == <<"venue","reserve">>
Gross == 2*101000
Lock == Gross + (Gross*10+9999) \div 10000
Initial(k) ==
    [venue |-> [rows |-> [i \in Customers |-> [status |-> "-", key |-> 0, at |-> 0,
                  due |-> 0, held |-> 0, cash |-> 250000, units |-> 0, id |-> 0]],
                queue |-> <<>>, head |-> 2, slots |-> 0, protected |-> 0,
                closed |-> 0, stock |-> IF k="thin" THEN 1 ELSE 2,
                ask |-> IF k="limit" THEN 101001 ELSE 100000,
                maker |-> 0, pool |-> 0, treasury |-> 0, tail |-> 0],
     reserve |-> [calls |-> 0]]
Park(d,a) ==
    LET i == a.who
        r == d.rows[i]
        lock == IF Fault="hold" THEN Gross ELSE Lock
    IN CASE r.key=a.key ->
                R!Refuse(IF a.due=r.due \/ Fault="terms" THEN "retry" ELSE "conflict")
         [] a.due<=a.now \/ (a.due>a.now+15*Sec /\ Fault#"long") -> R!Refuse("deadline")
         [] r.cash<lock -> R!Refuse("funds")
         [] d.head+d.slots>=4 \/ d.closed+d.protected>=2 -> R!Refuse("full")
         [] OTHER -> R!Accept([d EXCEPT !.queue=Append(@,i), !.slots=@+1,
                     !.protected=@+1, !.rows[i].status="held", !.rows[i].key=a.key,
                     !.rows[i].at=a.now, !.rows[i].due=a.due, !.rows[i].cash=@-lock,
                     !.rows[i].held=lock, !.rows[i].id=IF Fault="earlyId" THEN d.head+1 ELSE 0])
RangeOf(q) == {q[j] : j \in DOMAIN q}
Remove(q,i) == SelectSeq(q,LAMBDA j : j#i)
Finish(d,i,status,n) ==
    LET release == status \in {"paid","kill"}
        gross == n*100000
        bidFee == n*((100000*10) \div 10000)
        askFee == n*((100000*5) \div 10000)
        pool == (bidFee+askFee) \div 2
        id == IF release /\ (status#"kill" \/ Fault#"noKillId") THEN d.head+1 ELSE 0
    IN R!Accept([d EXCEPT !.queue=Remove(@,i), !.slots=@-1, !.protected=@-1, !.closed=@+1,
           !.rows[i].status=status, !.rows[i].held=0, !.rows[i].id=id,
           !.rows[i].cash=@+d.rows[i].held-gross-bidFee, !.rows[i].units=@+n,
           !.head=IF release THEN @+1 ELSE @, !.stock=@-n, !.maker=@+gross-askFee,
           !.pool=@+pool, !.treasury=@+bidFee+askFee-pool+IF Fault="fee" /\ n>0 THEN 1 ELSE 0,
           !.tail=IF Fault="tail" /\ status="kill" THEN 2-n ELSE @])
\* The publication, active flight and administrative flags are trusted local
\* snapshots. Only the authenticated invoker is taken from ingress.
Fresh(a,r) ==
    LET p == a.mark
        dispatch == IF Fault="arrival" THEN p.applied ELSE p.dispatch
    IN /\ p.market=4 \/ Fault="market"
       /\ p.epoch=1 \/ Fault="epoch"
       /\ p.accepted \/ Fault="diagnostic"
       /\ p.source \in {"primary","fallback"} /\ p.applied<=a.now
       /\ p.dispatch<=p.applied /\ p.observed<=p.applied /\ p.round>0
       /\ p.source#"fallback" \/ a.now<=p.observed+180*Sec \/ Fault="aged"
       /\ dispatch>r.at \/ (dispatch=r.at /\ (Fault="equal" \/ (p.source="fallback" /\ Fault="fallback")))
       /\ p.source#"fallback" \/ Fault#"observe" \/ p.observed>r.at
Resolve(d,a) ==
    LET cancel == a.op="cancel"
        i == IF cancel THEN a.target ELSE IF Len(d.queue)=0 THEN a.who
             ELSE IF Fault="fifo" /\ a.who \in RangeOf(d.queue) THEN a.who ELSE Head(d.queue)
        r == d.rows[i]
    IN CASE r.status#"held" -> R!Refuse("closed")
         [] cancel /\ a.who#i /\ Fault#"foreign" -> R!Refuse("owner")
         [] OTHER ->
           IF a.now>r.due \/ (a.now=r.due /\ Fault#"cutoff") THEN Finish(d,i,"expired",0)
           ELSE IF a.reset /\ Fault#"reset" THEN Finish(d,i,"reset",0)
           ELSE IF a.pause /\ Fault#"pause" THEN Finish(d,i,"paused",0)
           ELSE IF a.disconnect /\ Fault#"disconnect" THEN Finish(d,i,"detached",0)
           ELSE IF cancel THEN
                IF (a.now<r.at+3*Sec /\ Fault#"commit") \/ (a.flight>r.at /\ Fault#"flight")
                THEN R!Refuse("sealed") ELSE Finish(d,i,"cancelled",0)
           ELSE IF ~Fresh(a,r) THEN R!Refuse("wait")
           ELSE IF d.stock>=2 /\ (d.ask<=101000 \/ Fault="limit") THEN Finish(d,i,"paid",2)
           ELSE Finish(d,i,"kill",IF d.stock=1 /\ Fault="partial" THEN 1 ELSE 0)
\* Other funded traffic may neither spend held funds nor occupy capacity
\* promised to a pending stage. No ledger callback occurs on release.
Reduce(owner,d,a) ==
    CASE owner="reserve" -> R!Accept(d)
      [] a.op="stage" -> Park(d,a)
      [] a.op="spend" -> IF d.rows[a.who].cash<50000 /\ Fault#"spend" THEN R!Refuse("funds")
                        ELSE R!Accept(d)
      [] a.op="taker" ->
           IF Len(d.queue)>0 /\ (a.market=4 \/ Fault="other") /\ Fault#"pass"
              /\ Fresh(a,d.rows[Head(d.queue)]) THEN R!Refuse("queue")
           ELSE R!Accept(d)
      [] a.op="book" -> IF d.head+d.slots>=4 /\ Fault#"slot" THEN R!Refuse("full")
                       ELSE R!Accept([d EXCEPT !.head=@+1])
      [] a.op="close" -> IF d.closed+d.protected>=2 /\ Fault#"close" THEN R!Refuse("full")
                        ELSE R!Accept([d EXCEPT !.closed=@+1])
      [] OTHER -> Resolve(d,a)
Target == M!Target("venue","subnet",M!Policy({"controller"},{},{},FALSE),0)
Code(id) == U!Code(id,"private",1,1,R!Start(Initial("fresh")),0)
Post(image) == U!Hook(IF Fault="wipe" THEN [image EXCEPT !.heap=R!Start(Initial("fresh"))]
                      ELSE image, TRUE)
Fits(image) == TRUE
Restore(chain) ==
    LET base == [U!Empty("venue",0) EXCEPT !.installed=TRUE, !.code=Code("old"),
                                           !.heap=chain, !.pages=1]
        r == U!Apply(base,Target,"controller",U!Request("upgrade","keep",FALSE),
                     Code("new"),"Replica",U!Pass,U!Pass,U!Pass,Post,Fits)
    IN [chain |-> r.image.heap, ok |-> r.outcome="ok" /\ r.image.version=1 /\ r.image.heap=chain]
Execute(chain,a,mode,code) ==
    LET m == I!Start(I!Receive(I!Entry(Origin+100*Sec),a.now),a.now)
        out == R!Dispatch(chain,Owners,a,Reduce,mode#"busy",FALSE)
        trap == mode="trap"
        after == IC!Commit(chain,out.state,~trap \/ Fault="trap",TRUE)
        reason == IF out.kind="refusal" THEN out.reason ELSE out.kind
        r == I!Respond(m,a.now,IF trap THEN "rejected" ELSE "replied",reason)
        seen == IF mode="lost" THEN I!Forget(r) ELSE r
    IN [chain |-> after, ok |-> /\ R!Frame(chain,Owners,a,out) /\ reason=code
                                /\ (trap => after=chain /\ r.status="rejected")
                                /\ (mode="lost" => seen.status="done" /\ seen.payload="")
                                /\ (mode="normal" => seen.status="replied" /\ seen.payload=code)]

\* Explicitly expected statuses at every observation. An action carries only
\* its own inputs in Rechain, never an expectation or harness mode.
Mark(source,t,obs,applied) ==
    [market |-> 4, epoch |-> 1, round |-> 7, accepted |-> TRUE, source |-> source,
     dispatch |-> Origin+t*Sec, observed |-> Origin+obs*Sec, applied |-> Origin+applied*Sec]
E(t,op,who,want,code) ==
    [t |-> t, mode |-> "normal", want |-> want, code |-> code,
     a |-> [op |-> op, market |-> 4, who |-> who, target |-> 1, key |-> 41, due |-> End, now |-> t,
            mark |-> Mark("primary",13,13,14), flight |-> 0,
            reset |-> FALSE, pause |-> FALSE, disconnect |-> FALSE]]
One(x) == <<x,"-">>
OneBoth == <<"held","held">>
Pair(h,x,y) == IF h=1 THEN <<x,y>> ELSE <<y,x>>
Begin == E(At,"stage",1,One("held"),"commit")
Check(t,p) == [E(t*Sec,"process",2,One("held"),"wait") EXCEPT !.a.mark=p]
DoneAt(t,x) == E(t*Sec,"process",2,One(x),"commit")
Cancel(t,x,code) == E(t,"cancel",1,One(x),code)
Fill == DoneAt(14,"paid")
Again(x) == E(16*Sec,"stage",1,One(x),"retry")
Flight(t,x,code) == [Cancel(t,x,code) EXCEPT !.a.flight=12*Sec]
\* Explore all 24 orderings of a cancellation racing an eligible release
\* around either boundary, with or without a subsequent active dispatch.
\* Both messages see the same local time. Their outcomes use a separate
\* table of absolute boundaries rather than the reducer's relative checks.
Races == [t : {14*Sec-1,14*Sec,14*Sec+1,26*Sec-1,26*Sec,26*Sec+1},
          active : BOOLEAN, cancelFirst : BOOLEAN]
Race(c) ==
    LET expired == c.t \in {26*Sec,26*Sec+1}
        blocked == ~expired /\ (c.t=14*Sec-1 \/ c.active)
        paid == IF expired THEN "expired" ELSE "paid"
        first == CASE expired -> "expired" [] blocked -> "held" [] OTHER -> "cancelled"
        cancel(x,code) == [Cancel(c.t,x,code) EXCEPT !.a.flight=IF c.active THEN c.t-1 ELSE 0]
        apply(x,code) == [E(c.t,"process",2,One(x),code) EXCEPT !.a.mark=Mark("primary",12,12,13)]
    IN IF c.cancelFirst THEN
           <<Begin,cancel(first,IF blocked THEN "sealed" ELSE "commit"),
             IF blocked THEN apply(paid,"commit") ELSE apply(first,"closed")>>
       ELSE <<Begin,apply(paid,"commit"),cancel(paid,"closed")>>
Courses == {"fresh","fallback","cancel","flight","cutoff","short","pause","disconnect",
            "epoch","retry","fifo","thin","limit","intervening","age","late","race"}
History(k,h,c) ==
    CASE k="race" -> Race(c)
      [] k="fresh" ->
             <<Begin, Check(12,Mark("primary",10,10,12)), Check(12,Mark("primary",11,12,12)),
               Check(14,[Mark("primary",13,13,14) EXCEPT !.accepted=FALSE]),
               Check(14,[Mark("primary",13,13,14) EXCEPT !.market=3]),
               Check(14,[Mark("primary",13,13,14) EXCEPT !.epoch=0]), Fill,
               Cancel(14*Sec,"paid","closed"), Again("paid")>>
      [] k="fallback" ->
             <<Begin, Check(12,Mark("fallback",11,9,12)),
               [Fill EXCEPT !.a.mark=Mark("fallback",13,9,14)]>>
      [] k="age" ->
             <<Begin, Check(14,[Mark("fallback",12,9,13) EXCEPT !.observed=Origin+14*Sec-180*Sec-1]),
               [Fill EXCEPT !.a.mark=[Mark("fallback",13,9,14) EXCEPT !.observed=Origin+14*Sec-180*Sec]]>>
      [] k="late" ->
             <<Begin, Check(21,[Mark("primary",13,13,21) EXCEPT !.accepted=FALSE]),
               [DoneAt(22,"paid") EXCEPT !.a.mark=Mark("primary",21,21,22)]>>
      [] k="cancel" ->
             <<Begin, Cancel(14*Sec-1,"held","sealed"),
               [Cancel(14*Sec,"held","owner") EXCEPT !.a.who=2],
               [Cancel(14*Sec,"cancelled","commit") EXCEPT !.a.flight=At],
               E(14*Sec,"process",2,One("cancelled"),"closed"),
               Cancel(14*Sec,"cancelled","closed")>>
      [] k="flight" -> <<Begin, Flight(14*Sec,"held","sealed"), Fill>>
      [] k="cutoff" ->
             <<[Begin EXCEPT !.a.due=End+1, !.want=One("-"), !.code="deadline"],
               [Begin EXCEPT !.a.due=At, !.want=One("-"), !.code="deadline"],
               Begin, Flight(End-1,"held","sealed"), Flight(End,"expired","commit"),
               E(End,"process",2,One("expired"),"closed")>>
      [] k="short" -> <<[Begin EXCEPT !.a.due=14*Sec], DoneAt(14,"expired")>>
      [] k="pause" -> <<Begin, [DoneAt(14,"paused") EXCEPT !.a.pause=TRUE],
                           E(15*Sec,"process",1,One("paused"),"closed")>>
      [] k="disconnect" -> <<Begin, [DoneAt(14,"detached") EXCEPT !.a.disconnect=TRUE]>>
      [] k="epoch" -> <<Begin, [DoneAt(14,"reset") EXCEPT !.a.reset=TRUE]>>
      [] k="retry" ->
             <<[Begin EXCEPT !.mode="lost"], E(12*Sec,"stage",1,One("held"),"retry"),
               [E(12*Sec,"stage",1,One("held"),"conflict") EXCEPT !.a.due=End-1],
               E(12*Sec,"spend",1,One("held"),"funds"),
               [Fill EXCEPT !.mode="busy", !.code="busy", !.want=One("held")],
               [Fill EXCEPT !.mode="trap", !.want=One("held")],
               E(15*Sec,"keep",1,One("held"),"ok"), DoneAt(15,"paid"),
               E(15*Sec,"keep",1,One("paid"),"ok"), Again("paid")>>
      [] k="fifo" ->
             <<E(At,"stage",h,Pair(h,"held","-"),"commit"),
               E(At,"stage",3-h,OneBoth,"commit"), E(At,"book",h,OneBoth,"full"),
               E(At,"close",h,OneBoth,"full"),
               E(14*Sec,"process",3-h,Pair(h,"paid","held"),"commit"),
               E(14*Sec,"taker",h,Pair(h,"paid","held"),"queue"),
               [E(14*Sec,"taker",h,Pair(h,"paid","held"),"commit") EXCEPT !.a.market=3],
               E(14*Sec,"process",h,Pair(h,"paid","kill"),"commit"),
               E(15*Sec,"process",h,Pair(h,"paid","kill"),"closed")>>
      [] k="intervening" ->
             <<Begin, E(12*Sec,"book",2,One("held"),"commit"),
               E(12*Sec,"stage",2,One("held"),"full"), Fill>>
      [] OTHER -> <<Begin, DoneAt(14,"kill"), Again("kill")>>

\* Independent exact observations for this fixture, including the fee split.
RowOK(r,x) ==
    /\ r.status=x
    /\ r.key=(IF x="-" THEN 0 ELSE 41)
    /\ r.held=(IF x="held" THEN 202202 ELSE 0)
    /\ r.cash=(CASE x="held" -> 47798 [] x="paid" -> 49800 [] OTHER -> 250000)
    /\ r.units=(IF x="paid" THEN 2 ELSE 0)
    /\ (x \in {"paid","kill"} <=> r.id \in 3..4)
    /\ (x \notin {"paid","kill"} => r.id=0)
Exact(k,h,pc,want,d) ==
    LET held == {i \in Customers : want[i]="held"}
        paid == Cardinality({i \in Customers : want[i]="paid"})
        released == {i \in Customers : want[i] \in {"paid","kill"}}
        closed == {i \in Customers : want[i] \notin {"-","held"}}
        traffic == IF k="intervening" /\ pc>=2 THEN 1 ELSE 0
        stock == IF k="thin" THEN 1 ELSE 2
    IN /\ \A i \in Customers : RowOK(d.rows[i],want[i])
       /\ RangeOf(d.queue)=held /\ Len(d.queue)=Cardinality(held)
       /\ (Len(d.queue)=2 => d.queue= <<h,3-h>>)
       /\ d.slots=Len(d.queue) /\ d.protected=d.slots /\ d.closed=Cardinality(closed)
       /\ d.head=2+Cardinality(released)+traffic
       /\ d.head+d.slots<=4 /\ d.closed+d.protected<=2
       /\ (h \in released => d.rows[h].id=3+traffic)
       /\ (3-h \in released => d.rows[3-h].id=4)
       /\ d.tail=0 /\ d.stock+paid*2=stock /\ d.maker=paid*199900
       /\ d.pool=paid*150 /\ d.treasury=paid*150
       /\ d.rows[1].cash+d.rows[2].cash+d.rows[1].held+d.rows[2].held+
          d.maker+d.pool+d.treasury=500000
Init == \E k \in Courses : \E h \in (IF k="fifo" THEN Customers ELSE {1}) :
    \E c \in (IF k="race" THEN Races ELSE {[t |-> 0, active |-> FALSE, cancelFirst |-> FALSE]}) :
    s = [course |-> k, first |-> h, race |-> c, pc |-> 0, clock |-> C!Start({"venue"},0),
         chain |-> R!Start(Initial(k)), ok |-> TRUE]
Step ==
    /\ s.pc<Len(History(s.course,s.first,s.race))
    /\ LET e == History(s.course,s.first,s.race)[s.pc+1]
           clock == IF Origin+e.t=C!Now(s.clock,"venue") THEN s.clock
                    ELSE C!Advance(s.clock,"venue",Origin+e.t)
           a == [e.a EXCEPT !.now=C!Now(clock,"venue"), !.due=Origin+@,
                         !.flight=IF @=0 THEN 0 ELSE Origin+@]
           out == IF a.op="keep" THEN Restore(s.chain) ELSE Execute(s.chain,a,e.mode,e.code)
           d == out.chain.memory.venue
       IN s' = [s EXCEPT !.pc=@+1, !.clock=clock, !.chain=out.chain,
               !.ok=@ /\ out.ok /\ Exact(s.course,s.first,s.pc+1,e.want,d)
                      /\ out.chain.memory.reserve.calls=0
                      /\ R!Replays(Initial(s.course),Owners,Reduce,out.chain)]
Next == Step \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
StagingSafety == s.ok
Done(k) == s.course=k /\ s.pc=Len(History(k,s.first,s.race))
NeverFresh == ~Done("fresh")
NeverFallback == ~Done("fallback")
NeverAge == ~Done("age")
NeverLate == ~Done("late")
NeverCancel == ~Done("cancel")
NeverFlight == ~Done("flight")
NeverCutoff == ~Done("cutoff")
NeverShort == ~Done("short")
NeverPause == ~Done("pause")
NeverDisconnect == ~Done("disconnect")
NeverEpoch == ~Done("epoch")
NeverRetry == ~Done("retry")
NeverFirst == ~(Done("fifo") /\ s.first=1)
NeverSecond == ~(Done("fifo") /\ s.first=2)
NeverThin == ~Done("thin")
NeverLimit == ~Done("limit")
NeverIntervening == ~Done("intervening")
NeverBeforeExpiry == ~(Done("race") /\ s.race.t=End-1 /\ s.race.active
                        /\ s.race.cancelFirst /\ s.chain.memory.venue.rows[1].status="paid")
NeverAfterCommit == ~(Done("race") /\ s.race.t=14*Sec+1 /\ s.race.cancelFirst
                       /\ s.chain.memory.venue.rows[1].status="cancelled")
============================================================================
