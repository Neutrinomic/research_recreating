---------------------------- MODULE OrderHandles ----------------------------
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

\* Alice's stage key 7 will receive ticket ID 5. Key 5 is already an open
\* staged limit. Bob uses key 7 too. Ticket 3 is ordinary and 4 is killed FOK.
Owners == <<"venue","journal">>
Due == 26
Intent(owner,key,status,id) == [owner |-> owner,key |-> key,status |-> status,id |-> id]
Ticket(owner,key,id,phase) == [owner |-> owner,key |-> key,id |-> id,phase |-> phase]
A == Intent(1,5,18,1)
B == Intent(2,7,18,2)
F == Intent(1,3,3,4)
Book == <<Ticket(1,5,1,"live"),Ticket(2,7,2,"live"),Ticket(1,1,3,"live")>>
Killed == Ticket(1,3,4,"killed")
New == Ticket(1,8,6,"live")
Initial ==
    [venue |-> [stages |-> <<A,B,F,Intent(1,7,17,0)>>, live |-> Append(Book,Killed),
               archive |-> <<>>, free |-> 47798000, held |-> 202202000, coins |-> 0,
               bobHeld |-> 101101000,bobFree |-> 0, charges |-> 0, proceeds |-> 0, fees |-> 0, refunds |-> 0],
     journal |-> [revision |-> 0, calls |-> 0]]

\* Single bounded lookup of working slots or the retained (owner,ID) index.
\* A sequence stands for the archive map. No search order is trusted.
Unique(rows,indices) ==
    IF Cardinality(indices)=1 THEN rows[CHOOSE i \in indices : TRUE]
    ELSE Ticket(0,0,0,"missing")
Resolve(d,a) ==
    LET rows == IF Fault="archive" THEN d.live ELSE d.live \o d.archive
        ticket == Unique(rows,{i \in DOMAIN rows :
                    (IF Fault="slot" THEN i ELSE rows[i].id)=a.arg /\
                    (rows[i].owner=a.who \/ Fault="foreign")})
        who == IF Fault="foreign" THEN ticket.owner ELSE a.who
        key == IF Fault="namespace" THEN a.arg ELSE ticket.key
        match == {i \in DOMAIN d.stages :
                    LET r == d.stages[i]
                    IN r.owner=who /\ r.key=key /\ (r.id=a.arg \/ Fault="namespace")
                       /\ (r.status=18 \/ Fault="fok")}
        cmd == [op |-> "cancel",who |-> who,key |-> key,now |-> a.now]
    IN CASE a.arg=0 -> R!Refuse("invalid")
         [] Cardinality(match)=1 ->
               CASE ticket.phase="filled" -> R!Refuse("filled")
                 [] ticket.phase \in {"expired","cancelled"} -> R!Refuse("retry")
                 [] OTHER -> R!Accept(cmd)
         [] Fault="fallback" /\ ticket.id=0 -> R!Accept([cmd EXCEPT !.key=a.arg])
         [] Fault="ordinary" /\ ticket.id=3 -> R!Accept([cmd EXCEPT !.op="wide"])
         [] Fault="sweep" /\ a.now>=Due -> R!Accept([cmd EXCEPT !.op="expire",!.who=1,!.key=7])
         [] OTHER -> R!Refuse("missing")
DispatchKey(d,a) ==
    CASE a.who=0 /\ Fault#"guest" -> R!Refuse("guest")
      [] a.op="id" -> Resolve(d,a)
      [] OTHER -> R!Accept([op |-> IF a.op="key" THEN "cancel" ELSE a.op,
                            who |-> a.who,key |-> a.arg,now |-> a.now])

\* Starting at the funded checkpoint of StageRest, release fills one lot.
\* A second seller can take the live remainder at its resting price.
Release(d) ==
    [d EXCEPT !.live=Append(@,Ticket(1,7,5,"live")),
              !.stages[4]=Intent(1,7,18,IF Fault="link" THEN 4 ELSE 5),
              !.held=101101000,!.free=@+1001000,!.coins=100000000,!.charges=100000,
              !.proceeds=99950000,!.fees=150000]
Phase(d,id,phase) ==
    [d EXCEPT !.live=[i \in DOMAIN d.live |->
        LET t == d.live[i] IN IF t.id=id \/ (Fault="watermark" /\ t.owner=1 /\ t.id<id /\ t.phase="live")
                              THEN [t EXCEPT !.phase=phase] ELSE t]]
Fill(d) ==
    [Phase(d,5,"filled") EXCEPT !.coins=@+100000000,!.free=@+50500,!.held=0,
                                !.charges=@+50500,!.proceeds=@+100899000,!.fees=@+151500]
Half(d) ==
    [d EXCEPT !.coins=@+50000000,!.free=@+25250,!.held=50550500,
              !.charges=@+25250,!.proceeds=@+50449500,!.fees=@+75750]
Close(d,stage,late) ==
    LET waiting == stage.status=17
        next == IF waiting THEN [d EXCEPT !.stages[4].status=IF late THEN 21 ELSE 20]
                ELSE Phase(d,stage.id,IF late THEN "expired" ELSE "cancelled")
        pay == CASE Fault="original" -> 202202000
                 [] Fault="stale" /\ d.coins=150000000 -> 101101000
                 [] OTHER -> d.held
    IN IF stage.owner=2
       THEN [next EXCEPT !.bobHeld=0,!.bobFree=@+d.bobHeld]
       ELSE [next EXCEPT !.free=@+pay,!.held=0,!.refunds=@+1,
                    !.coins=IF Fault="erase" THEN 0 ELSE @]
Pack(d) ==
    [d EXCEPT !.archive=@ \o SelectSeq(d.live,LAMBDA t : t.phase#"live"),
              !.live=Append(SelectSeq(@,LAMBDA t : t.phase="live"),New)]
Venue(d,a) ==
    LET intents == {i \in DOMAIN d.stages : d.stages[i].key=a.key /\ (d.stages[i].owner=a.who \/ Fault="scope")}
        r == IF Cardinality(intents)=1 THEN d.stages[CHOOSE i \in intents:TRUE]
             ELSE Intent(0,0,0,0)
        rows == d.live \o d.archive
        t == Unique(rows,{i \in DOMAIN rows : rows[i].owner=a.who /\ rows[i].key=a.key /\ rows[i].id=r.id})
        late == a.now>Due \/ (a.now=Due /\ Fault#"inclusive")
    IN CASE a.op="pack" -> R!Accept(Pack(d))
         [] a.op="wide" -> R!Accept(Phase(d,3,"cancelled"))
         [] r.status=0 -> R!Refuse("missing")
         [] r.status=3 -> R!Refuse("filled")
         [] r.status \in {20,21} -> R!Refuse("retry")
         [] r.status=18 /\ t.phase="filled" -> R!Refuse("filled")
         [] r.status=18 /\ t.phase \in {"expired","cancelled"} ->
             IF Fault="double" THEN R!Accept(Close(d,r,late)) ELSE R!Refuse("retry")
         [] r.status=18 /\ t.phase#"live" -> R!Refuse("missing")
         [] late -> R!Accept(Close(d,r,TRUE))
         [] a.op="cancel" ->
             IF (r.status=17 \/ Fault="reseal") /\ a.now<14 THEN R!Refuse("sealed")
             ELSE R!Accept(Close(d,r,FALSE))
         [] a.op="release" /\ r.status=17 -> R!Accept(Release(d))
         [] a.op="half" /\ r.status=18 -> R!Accept(Half(d))
         [] a.op="hit" /\ r.status=18 -> R!Accept(Fill(d))
         [] OTHER -> R!Refuse("retry")
Reduce(owner,d,a) ==
    IF owner="venue" THEN Venue(d,a)
    ELSE R!Accept([d EXCEPT !.revision=@+1,!.calls=IF Fault="send" THEN @+1 ELSE @])

Target == M!Target("venue","subnet",M!Policy({"controller"},{},{},FALSE),0)
Code(id) == U!Code(id,"private",1,1,R!Start(Initial),0)
Post(image) == U!Hook(IF Fault="wipe" THEN [image EXCEPT !.heap=R!Start(Initial)]
                      ELSE image, TRUE)
Fits(image) == TRUE
Restore(chain) ==
    LET base == [U!Empty("venue",0) EXCEPT !.installed=TRUE, !.code=Code("old"),!.heap=chain,!.pages=1]
        r == U!Apply(base,Target,"controller",U!Request("upgrade","keep",FALSE),
                     Code("new"),"Replica",U!Pass,U!Pass,U!Pass,Post,Fits)
    IN [chain |-> r.image.heap, ok |-> r.outcome="ok" /\ r.image.version=1 /\ r.image.heap=chain]
Execute(chain,a,mode,expected) ==
    LET m == I!Start(I!Receive(I!Entry(100),a.now),a.now)
        p == DispatchKey(chain.memory.venue,a)
        out == IF p.ok THEN R!Dispatch(chain,Owners,p.value,Reduce,mode#"busy",FALSE)
               ELSE [kind |-> "refusal",reason |-> p.value,state |-> chain]
        reason == IF out.kind="refusal" THEN out.reason ELSE out.kind
        trap == mode="trap"
        after == IC!Commit(chain,out.state,~trap \/ Fault="trap",TRUE)
        r == I!Respond(m,a.now,IF trap THEN "rejected" ELSE "replied",reason)
        seen == IF mode="lost" THEN I!Forget(r) ELSE r
    IN [chain |-> after,ok |-> /\ reason=expected /\ R!Frame(chain,Owners,p.value,out)
                                /\ (out.kind#"commit" => after=chain)
                                /\ (trap => after=chain /\ seen.status="rejected")
                                /\ (mode="lost" => seen.status="done" /\ seen.payload="")
                                /\ (mode="normal" => seen.payload=expected /\ seen.status="replied")]

\* Oracle values are literal ckUSDC atoms, independent of the reducer.
\* A packed book excludes the closed FOK. A new customer ticket recycles
\* its slot. Only closed target tickets can be in the archive.
Exact(c,x,packed,moved,bob) ==
    LET d == c.memory.venue
        issued == x \in {"partial","cancelled","filled","expired","half","small"}
        resting == x \in {"partial","half"}
        base == IF bob THEN [Book EXCEPT ![2].phase="cancelled"] ELSE Book
        target == Ticket(1,7,5,CASE resting -> "live" [] x="small" -> "cancelled" [] OTHER -> x)
        expectedStage == Intent(1,7,CASE issued -> 18 [] x="waiting" -> 17
                                        [] x="void" -> 20 [] OTHER -> 21,
                                 IF issued THEN 5 ELSE 0)
        open == IF resting THEN Append(base,target) ELSE base
        held == <<d.free,d.held,d.coins,d.charges,d.proceeds,d.fees,d.refunds>>
        want == CASE x="waiting" -> <<47798000,202202000,0,0,0,0,0>>
                  [] x="partial" -> <<48799000,101101000,100000000,100000,99950000,150000,0>>
                  [] x="half" -> <<48824250,50550500,150000000,125250,150399500,225750,0>>
                  [] x="small" -> <<99374750,0,150000000,125250,150399500,225750,1>>
                  [] x="filled" -> <<48849500,0,200000000,150500,200849000,301500,0>>
                  [] x \in {"expired","cancelled"} -> <<149900000,0,100000000,100000,99950000,150000,1>>
                  [] OTHER -> <<250000000,0,0,0,0,0,1>>
        combined == d.live \o d.archive
    IN /\ held=want /\ d.free+d.held+d.proceeds+d.fees=250000000
       /\ d.stages= <<A,B,F,expectedStage>>
       /\ <<d.bobHeld,d.bobFree>>=(IF bob THEN <<0,101101000>> ELSE <<101101000,0>>)
       /\ IF packed THEN
             /\ d.archive=(IF issued /\ ~resting /\ ~moved THEN <<Killed,target>> ELSE <<Killed>>)
             /\ d.live=Append(IF moved THEN Append(Book,target) ELSE open,New)
          ELSE /\ d.archive= <<>>
               /\ d.live=(IF issued THEN base \o <<Killed,target>> ELSE Append(base,Killed))
       /\ Cardinality({combined[i].id : i \in DOMAIN combined})=Len(combined)
       /\ c.memory.journal.revision=Len(c.history) /\ c.memory.journal.calls=0
       /\ \A i \in DOMAIN c.history :
              c.history[i].op="cancel" => c.history[i].who \in {1,2} /\ c.history[i].key=7

E(t,op,who,arg,phase,code) ==
    [t |-> t,phase |-> phase,code |-> code,mode |-> "normal",packed |-> FALSE,moved |-> FALSE,bob |-> FALSE,
     a |-> [op |-> op,who |-> who,arg |-> arg,now |-> t]]
ById(t,x,code) == E(t,"id",1,5,x,code)
ByKey(t,x,code) == E(t,"key",1,7,x,code)
Action(t,op,x,code) == E(t,op,1,7,x,code)
Keep(t,x) == Action(t,"keep",x,"ok")
Packed(e) == [e EXCEPT !.packed=TRUE]
BobClosed(e) == [e EXCEPT !.bob=TRUE]
PackAt(t,x) == Packed(Action(t,"pack",x,"commit"))
Go == Action(13,"release","partial","commit")
Stop == ById(13,"cancelled","commit")
Races == [at : {25,26,27}, byKey : BOOLEAN, cancelFirst : BOOLEAN]
Public(r) ==
    LET close(x,code) == IF r.byKey THEN ByKey(r.at,x,code) ELSE ById(r.at,x,code)
        hit(x,code) == Action(r.at,"hit",x,code)
        expired == r.at>=Due
        x == IF expired THEN "expired" ELSE "cancelled"
    IN IF r.cancelFirst THEN <<Go,close(x,"commit"),hit(x,"retry")>>
       ELSE IF expired THEN <<Go,hit("expired","commit"),close("expired","retry")>>
       ELSE <<Go,hit("filled","commit"),close("filled","filled")>>
Fixed == {"early","collision","owner","ordinary","fok","unknown","due","pre",
          "busy","trap","lost","liveKeep","closedKeep","filledKeep","seal","deadline","half","bob"}
Paths == Fixed \cup {"race"}
Schedule(k,r) ==
    CASE k="race" -> Public(r)
      [] k="early" -> <<ById(12,"waiting","missing"),Go,ByKey(13,"cancelled","commit")>>
      [] k="collision" -> <<Go,Stop,ByKey(14,"cancelled","retry"),ById(15,"cancelled","retry")>>
      [] k="owner" -> <<Go,E(13,"id",2,5,"partial","missing"),E(13,"id",1,2,"partial","missing"),
                         E(13,"id",0,5,"partial","guest"),Stop>>
      [] k="ordinary" -> <<Go,E(13,"id",1,3,"partial","missing"),Stop>>
      [] k="fok" -> <<Go,E(13,"id",1,4,"partial","missing"),Stop>>
      [] k="half" -> <<Go,Action(14,"half","half","commit"),ById(15,"small","commit"),
                        PackAt(16,"small"),Packed(ByKey(17,"small","retry"))>>
      [] k="bob" -> <<Go,BobClosed(E(14,"id",2,2,"partial","commit")),
                       BobClosed(E(14,"key",2,7,"partial","retry")),
                       BobClosed(ByKey(14,"cancelled","commit"))>>
      [] k="unknown" -> <<Go,E(13,"id",1,0,"partial","invalid"),E(13,"id",1,7,"partial","missing"),Stop>>
      [] k="due" -> <<Go,E(26,"id",2,5,"partial","missing"),E(26,"id",1,8,"partial","missing"),
                       Action(26,"expire","expired","commit"),ById(26,"expired","retry")>>
      [] k="pre" -> <<ByKey(14,"void","commit"),Action(14,"release","void","retry"),
                       ById(14,"void","missing"),ByKey(14,"void","retry")>>
      [] k="busy" -> <<Go,[ById(14,"partial","busy") EXCEPT !.mode="busy"],
                        ById(15,"cancelled","commit")>>
      [] k="trap" -> <<Go,[ById(14,"partial","commit") EXCEPT !.mode="trap"],
                        Keep(14,"partial"),ByKey(15,"cancelled","commit")>>
      [] k="lost" -> <<Go,[Stop EXCEPT !.mode="lost"],Keep(14,"cancelled"),
                        ById(14,"cancelled","retry"),ByKey(15,"cancelled","retry")>>
      [] k="liveKeep" -> <<Go,PackAt(14,"partial"),Packed(Keep(15,"partial")),
                            Packed(E(15,"id",1,4,"partial","missing")),
                            [Packed(ById(16,"cancelled","commit")) EXCEPT !.moved=TRUE],
                            [Packed(ByKey(16,"cancelled","retry")) EXCEPT !.moved=TRUE]>>
      [] k="closedKeep" -> <<Go,Stop,PackAt(14,"cancelled"),Packed(Keep(15,"cancelled")),
                              Packed(ById(16,"cancelled","retry")),Packed(ByKey(16,"cancelled","retry"))>>
      [] k="filledKeep" -> <<Go,Action(14,"hit","filled","commit"),PackAt(15,"filled"),
                              Packed(Keep(16,"filled")),Packed(ById(17,"filled","filled"))>>
      [] k="seal" -> <<ByKey(13,"waiting","sealed"),Go,Stop>>
      [] k="deadline" -> <<Action(26,"release","timed","commit"),ById(26,"timed","missing")>>

Init ==
    \E k \in Paths :
      \E r \in (IF k="race" THEN Races ELSE {[at |-> 26,byKey |-> FALSE,cancelFirst |-> FALSE]}) :
        s=[course |-> k,race |-> r,pc |-> 0,clock |-> C!Start({"venue"},11),
             chain |-> R!Start(Initial),ok |-> TRUE]
Step ==
    /\ s.pc<Len(Schedule(s.course,s.race))
    /\ LET e == Schedule(s.course,s.race)[s.pc+1]
           clock == IF e.t=C!Now(s.clock,"venue") THEN s.clock ELSE C!Advance(s.clock,"venue",e.t)
           a == [e.a EXCEPT !.now=C!Now(clock,"venue")]
           result == IF a.op="keep" THEN Restore(s.chain) ELSE Execute(s.chain,a,e.mode,e.code)
           next == result.chain
       IN s' = [s EXCEPT !.pc=@+1,!.clock=clock,!.chain=next,
                !.ok=@ /\ result.ok /\ Exact(next,e.phase,e.packed,e.moved,e.bob)
                       /\ R!Replays(Initial,Owners,Reduce,next)]
Next == Step \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
OrderHandlesSafety == s.ok /\ (s.pc=0 => Exact(s.chain,"waiting",FALSE,FALSE,FALSE))
Done(k) == s.course=k /\ s.pc=Len(Schedule(k,s.race))
NeverBefore == ~Done("early")
NeverCollision == ~Done("collision")
NeverForeign == ~Done("owner")
NeverOrdinary == ~Done("ordinary")
NeverFok == ~Done("fok")
NeverHalf == ~Done("half")
NeverBob == ~Done("bob")
NeverUnknown == ~Done("unknown")
NeverDue == ~Done("due")
NeverPre == ~Done("pre")
NeverBusy == ~Done("busy")
NeverTrap == ~Done("trap")
NeverLost == ~Done("lost")
NeverPack == ~Done("liveKeep")
NeverClosed == ~Done("closedKeep")
NeverFilled == ~Done("filledKeep")
NeverSeal == ~Done("seal")
NeverDeadline == ~Done("deadline")
NeverHitFirst == ~(Done("race") /\ ~s.race.byKey /\ ~s.race.cancelFirst /\ s.race.at=25)
NeverCancelFirst == ~(Done("race") /\ ~s.race.byKey /\ s.race.cancelFirst /\ s.race.at=25)
NeverEqual == ~(Done("race") /\ s.race.byKey /\ s.race.at=26)
=============================================================================
