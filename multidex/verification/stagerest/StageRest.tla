------------------------------ MODULE StageRest ------------------------------
EXTENDS Naturals, Sequences
IC == INSTANCE ICRules
I == INSTANCE ICIngress
C == INSTANCE ICClock
R == INSTANCE Rechain
M == INSTANCE ICManagement
U == INSTANCE ICInstall
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* Three ranks within each second represent 0, 1 and 999999999 ns.
\* Quote units are ckUSDC atoms. Each counted lot is one whole ckBTC.
Sec == 3
At == 11*Sec
End == 26*Sec
Cap == 101000000
Hold(n) == n*Cap + ((n*Cap + 999) \div 1000)
Owners == <<"venue","journal">>

\* Other claims at the protected tail: freezes, payments, callbacks,
\* scans and leases. Two public asks and 125 other waiting limits leave
\* one order slot for the modeled bid. Charge makers even after a fill.
NonOrders == 5 + 128 + 8*(1+64) + 16
Other == NonOrders + 2 + 125*2
Floor(n) == NonOrders + (128-n) + 2*n
Bound == /\ NonOrders=669 /\ Other=921 /\ Floor(128)=925
         /\ \A n \in 0..128 : Floor(n)=797+n /\ Floor(n)<=1024
Checkpoints == {"tail","surplus","prepare","dispatch","retrySend"}
Left(k) == CASE k="tail" -> 923 [] k="prepare" -> 990 [] k="dispatch" -> 988
             [] k \in {"retrySend","surplus"} -> 924 [] k="cutoff" -> 1024 [] OTHER -> 1025
Empty(k) ==
    [phase |-> "blank", key |-> 0, created |-> 0, due |-> 0, original |-> 0,
     cash |-> 250000000, held |-> 0, units |-> 0, gross |-> 0, fee |-> 0,
     head |-> 2, id |-> 0, slot |-> 0, protected |-> 0, live |-> 0,
     released |-> 0, tape |-> <<>>, prices |-> <<>>, times |-> <<>>,
     ask |-> CASE k="price" -> <<Cap,100000000>>
                [] k \in {"time","id"} -> <<100000000,100000000>>
                [] k="dry" -> <<102000000,103000000>>
                [] OTHER -> <<100000000,102000000>>,
     entered |-> IF k="id" THEN <<8,8>> ELSE <<9,8>>,
     stock |-> <<1,1,1>>, seller |-> <<0,0,0>>, pool |-> 0, treasury |-> 0]
Parked(d,lock,n) ==
    [d EXCEPT !.phase="waiting", !.key=41, !.created=At, !.due=End, !.original=lock,
              !.cash=@-lock, !.held=lock, !.slot=1, !.protected=n]
Initial(k) ==
    [venue |-> IF k \in Checkpoints THEN Parked(Empty(k),202202000,2) ELSE Empty(k),
     journal |-> [left |-> Left(k), calls |-> 0]]
Park(d,a) ==
    LET lock == IF Fault="hold" THEN 2*Cap ELSE Hold(2)
    IN CASE d.key=a.key -> R!Refuse(IF a.deadline=d.due \/ Fault="terms" THEN "retry" ELSE "conflict")
         [] d.key#0 -> R!Refuse("full")
         [] a.deadline<=a.now \/ a.deadline>a.now+15*Sec -> R!Refuse("deadline")
         [] lock>d.cash -> R!Refuse("funds")
         [] OTHER -> R!Accept([Parked(d,lock,IF Fault="single" THEN 1 ELSE 2)
                               EXCEPT !.id=IF Fault="earlyId" THEN 3 ELSE 0,
                                      !.created=a.now, !.due=a.deadline])

\* Existing makers supply one lot each. ID 3 is the staged customer's
\* new public bid. A later incoming sale against that bid pays taker fees.
Trade(d,i,price,t) ==
    LET makerBid == i=3
        buyerFee == IF makerBid /\ Fault#"role" THEN price \div 2000 ELSE price \div 1000
        sellerFee == IF makerBid THEN price \div 1000 ELSE price \div 2000
        pool == (buyerFee+sellerFee) \div 2
    IN [d EXCEPT !.stock[i]=@-1, !.seller[i]=@+price-sellerFee,
        !.held=@-price-buyerFee, !.units=@+1, !.gross=@+price, !.fee=@+buyerFee,
        !.pool=@+pool, !.treasury=@+buyerFee+sellerFee-pool+IF Fault="fee" THEN 1 ELSE 0,
        !.tape=Append(@,i), !.prices=Append(@,price), !.times=Append(@,t)]
First(d) ==
    CASE d.ask[1]#d.ask[2] -> IF (d.ask[1]<d.ask[2]) # (Fault="price") THEN 1 ELSE 2
      [] d.entered[1]#d.entered[2] -> IF (d.entered[1]<d.entered[2]) # (Fault="time") THEN 1 ELSE 2
      [] OTHER -> IF Fault="id" THEN 2 ELSE 1
Take(d,i,a) ==
    LET price == CASE Fault="mark" -> a.mark.quote [] Fault="capPrice" -> Cap
                   [] OTHER -> d.ask[i]
    IN IF d.ask[i]<=Cap \/ Fault="limit"
       THEN Trade(d,i,price,IF Fault="timestamp" THEN d.created ELSE a.now) ELSE d
Balance(d) ==
    LET left == 2-d.units
        reserve == CASE left=0 -> 0 [] Fault="naked" -> 0
                     [] Fault="ceiling" -> left*Cap [] OTHER -> Hold(left)
    IN [d EXCEPT !.phase=IF left=0 THEN "filled" ELSE "resting",
        !.live=left, !.cash=@+d.held-reserve, !.held=reserve,
        !.protected=IF left=0 \/ Fault="drop" THEN 0 ELSE 1]
Release(d,a) ==
    LET i == First(d)
        filled == Take(Take(d,i,a),3-i,a)
        next == Balance(filled)
    IN R!Accept([next EXCEPT !.released=a.now, !.head=@+1, !.id=d.head+1, !.slot=0,
                 !.due=IF Fault="extend" THEN a.now+15*Sec ELSE @])
Close(d,reason) ==
    R!Accept([d EXCEPT !.phase=reason, !.cash=@+d.held+IF Fault="refund" THEN d.original ELSE 0,
              !.held=0, !.slot=0, !.protected=0, !.live=0])
Fresh(d,a) ==
    LET p == a.mark
        dispatch == IF Fault="arrival" THEN p.applied ELSE p.dispatch
    IN /\ p.market=1 \/ Fault="market"
       /\ p.epoch=1 \/ Fault="epoch"
       /\ p.accepted \/ Fault="diagnostic"
       /\ p.dispatch<=p.applied /\ p.applied<=a.now /\ p.observed<=p.applied
       /\ dispatch>d.created \/ (dispatch=d.created /\ Fault="equal")
Resolve(d,a) ==
    LET held == d.phase="waiting"
        cancel == a.op \in {"cancel","byId"}
        sealed == (a.now<d.created+3*Sec /\ Fault#"commit")
                  \/ (a.flight>d.created /\ Fault#"flight")
    IN CASE d.phase \notin {"waiting","resting"} -> R!Refuse("closed")
         [] cancel /\ a.who#1 /\ Fault#"foreign" -> R!Refuse("owner")
         [] cancel /\ a.key#d.key /\ Fault#"key" -> R!Refuse("identity")
         [] a.op="byId" /\ (held \/ a.id#d.id) /\ Fault#"alias" -> R!Refuse("identity")
         [] a.now>d.due \/ (a.now=d.due /\ Fault#"cutoff") -> Close(d,"expired")
         [] a.disconnect /\ Fault#"disconnect" -> Close(d,"detached")
         [] held /\ a.pause /\ Fault#"pause" -> Close(d,"paused")
         [] held /\ a.reset /\ Fault#"reset" -> Close(d,"reset")
         [] cancel -> IF (held \/ Fault="reseal") /\ sealed THEN R!Refuse("sealed")
                      ELSE Close(d,"cancelled")
         [] held /\ a.op="release" -> IF Fresh(d,a) THEN Release(d,a) ELSE R!Refuse("wait")
         [] ~held /\ a.op="hit" /\ d.live=1 -> R!Accept(Balance(Trade(d,3,Cap,a.now)))
         [] OTHER -> R!Refuse("phase")

\* Journal admission uses the pre-state obligation from the same snapshot.
\* No new stage inside the protected tail. A surplus page, preparation,
\* first dispatch or retry must still leave all promised records available.
Journal(j,a) ==
    LET due == Other + a.owed - (IF Fault="legacy" /\ a.owed=2 THEN 1 ELSE 0)
        cost == CASE a.op="prepare" -> 68 [] a.op="dispatch" -> 66
                  [] a.op="retrySend" -> 2 [] a.op="page" -> 1 [] OTHER -> 0
    IN IF j.left=0 \/ (a.op="stage" /\ j.left<=1024 /\ Fault#"tailStage")
          \/ (cost>0 /\ (j.left<due+cost \/ (Fault="strict" /\ j.left=due+cost)))
       THEN R!Refuse("capacity")
       ELSE R!Accept([j EXCEPT !.left=@-1, !.calls=IF Fault="ledger" THEN @+1 ELSE @])
Reduce(owner,d,a) ==
    CASE owner="journal" -> Journal(d,a)
      [] a.op="stage" -> Park(d,a)
      [] a.op \in {"prepare","dispatch","retrySend","page"} -> R!Accept(d)
      [] a.op="book" -> IF d.head+d.slot>=3 /\ Fault#"slot" THEN R!Refuse("full") ELSE R!Accept(d)
      [] a.op="spend" -> IF d.cash<50000000 /\ Fault#"spend" THEN R!Refuse("funds") ELSE R!Accept(d)
      [] OTHER -> Resolve(d,a)

Target == M!Target("venue","subnet",M!Policy({"controller"},{},{},FALSE),0)
Code(id) == U!Code(id,"private",1,1,R!Start(Initial("worked")),0)
Post(image) == U!Hook(IF Fault="wipe" THEN [image EXCEPT !.heap=R!Start(Initial("worked"))]
                      ELSE image, TRUE)
Fits(image) == TRUE
RECURSIVE Replay(_,_,_)
Replay(k,h,n) ==
    IF n=0 THEN R!Start(Initial(k))
    ELSE LET c == Replay(k,h,n-1)
             a == h[n]
         IN R!Dispatch(c,Owners,a,Reduce,TRUE,FALSE).state
Restore(k,chain) ==
    LET base == [U!Empty("venue",0) EXCEPT !.installed=TRUE, !.code=Code("old"),
                                           !.heap=chain, !.pages=1]
        r == U!Apply(base,Target,"controller",U!Request("upgrade","keep",FALSE),
                     Code("new"),"Replica",U!Pass,U!Pass,U!Pass,Post,Fits)
        count == Len(chain.history)
        rebuilt == Replay(k,r.image.heap.history,IF Fault="skip" /\ count>0 THEN count-1
                                                ELSE Len(r.image.heap.history))
    IN [chain |-> rebuilt, ok |-> r.outcome="ok" /\ r.image.version=1 /\ r.image.heap=chain /\ rebuilt=chain]
Execute(chain,a,mode,code) ==
    LET m == I!Start(I!Receive(I!Entry(100*Sec),a.now),a.now)
        out == R!Dispatch(chain,Owners,a,Reduce,mode#"busy",FALSE)
        trap == mode="trap"
        after == IC!Commit(chain,out.state,~trap \/ Fault="trap",TRUE)
        reason == IF out.kind="refusal" THEN out.reason ELSE out.kind
        r == I!Respond(m,a.now,IF trap THEN "rejected" ELSE "replied",reason)
        seen == IF mode="lost" THEN I!Forget(r) ELSE r
    IN [chain |-> after, ok |-> /\ R!Frame(chain,Owners,a,out) /\ reason=code
                                /\ (trap => after=chain /\ seen.status="rejected")
                                /\ (mode="lost" => seen.status="done" /\ seen.payload="")
                                /\ (mode="normal" => seen.status="replied" /\ seen.payload=code)]

\* Test expectations and transport mode never enter the economic log.
Mark(dispatch,applied) ==
    [market |-> 1, epoch |-> 1, round |-> 7, accepted |-> TRUE, source |-> "primary",
     dispatch |-> dispatch*Sec, observed |-> dispatch*Sec, applied |-> applied*Sec, quote |-> 100000000]
E(t,op,want,code) ==
    [t |-> t, want |-> want, code |-> code, mode |-> "normal",
     a |-> [op |-> op, who |-> 1, key |-> 41, id |-> 3, deadline |-> End,
            now |-> t, flight |-> 0, mark |-> Mark(12,13), pause |-> FALSE, reset |-> FALSE,
            disconnect |-> FALSE, owed |-> 0]]
Begin == E(At,"stage","waiting","commit")
AtRelease(x) == E(13*Sec,"release",x,"commit")
Partial == AtRelease("partial")
Cancel(t,x,code) == E(t,"cancel",x,code)
Keep(t,x) == E(t,"keep",x,"ok")
\* The first mark already applied at 13. Only a separate, later fetch
\* can still be active while it authorizes release.
NextFetch == 13*Sec+1
Flight(e) == [e EXCEPT !.a.flight=NextFetch]
Refuse(m) == [E(13*Sec,"release","waiting","wait") EXCEPT !.a.mark=m]
Again(t,x) == E(t,"stage",x,"retry")
Races == [t : {14*Sec-1,14*Sec,14*Sec+1,End-1,End,End+1}, active : BOOLEAN, cancelFirst : BOOLEAN]
PublicRaces == [t : {End-1,End,End+1}, active : {FALSE}, cancelFirst : BOOLEAN]
ReleaseRace(r) ==
    LET expired == r.t>=End
        blocked == r.t<14*Sec \/ r.active
        ca(x,c) == [Cancel(r.t,x,c) EXCEPT !.a.flight=IF r.active THEN NextFetch ELSE 0]
        go(x,c) == E(r.t,"release",x,c)
    IN CASE expired /\ r.cancelFirst -> <<Begin,ca("expired","commit"),go("expired","closed")>>
         [] expired -> <<Begin,go("expired","commit"),ca("expired","closed")>>
         [] ~r.cancelFirst -> <<Begin,go("partial","commit"),ca("closed","commit")>>
         [] blocked -> <<Begin,ca("waiting","sealed"),go("partial","commit")>>
         [] OTHER -> <<Begin,ca("cancelled","commit"),go("cancelled","closed")>>
PublicRace(r) ==
    LET x == IF r.t>=End THEN "restExpired" ELSE IF r.cancelFirst THEN "closed" ELSE "later"
        first == IF r.cancelFirst THEN "cancel" ELSE "hit"
        last == IF r.cancelFirst THEN "hit" ELSE "cancel"
    IN <<Begin,Partial,E(r.t,first,x,"commit"),E(r.t,last,x,"closed")>>
Paths == {"worked","mark","proof","owner","expiry","keep","tail","surplus","cutoff","prepare","dispatch",
          "retrySend","spend","pause","disconnect","reset","restDetach","dry","price","time","id",
          "releaseRace","publicRace"}
Schedule(k,r) ==
    CASE k="releaseRace" -> ReleaseRace(r)
      [] k="publicRace" -> PublicRace(r)
      [] k="worked" ->
          <<Begin, Refuse(Mark(10,12)), Refuse(Mark(11,12)), Partial,
            E(40,"release","partial","phase"), Flight(Cancel(40,"closed","commit")),
            Cancel(41,"closed","closed"), Again(42,"closed")>>
      [] k="mark" -> <<Begin,[Partial EXCEPT !.a.mark.quote=93000000],E(40,"byId","closed","commit")>>
      [] k="proof" ->
          <<Begin,Refuse([Mark(12,13) EXCEPT !.market=4]),Refuse([Mark(12,13) EXCEPT !.epoch=2]),
            Refuse([Mark(12,13) EXCEPT !.accepted=FALSE]),Partial>>
      [] k="owner" ->
          <<Begin,E(36,"byId","waiting","identity"),Partial,
            [Cancel(40,"partial","owner") EXCEPT !.a.who=2],
            [Cancel(40,"partial","identity") EXCEPT !.a.key=99],
            [E(40,"byId","partial","identity") EXCEPT !.a.id=2],
            E(40,"byId","closed","commit")>>
      [] k="expiry" ->
          <<Begin,Partial,E(End-1,"sweep","partial","phase"),
            E(End,"sweep","restExpired","commit"),E(End+1,"hit","restExpired","closed")>>
      [] k="keep" ->
          <<[Begin EXCEPT !.mode="lost"],Again(36,"waiting"),
            [Again(36,"waiting") EXCEPT !.a.deadline=End-1,!.code="conflict"],
            Keep(36,"waiting"),[Partial EXCEPT !.mode="busy",!.code="busy",!.want="waiting"],
            [Partial EXCEPT !.mode="trap",!.want="waiting"],Keep(39,"waiting"),
            [Partial EXCEPT !.mode="lost"],Keep(40,"partial"),Again(40,"partial"),
            [Cancel(41,"partial","commit") EXCEPT !.mode="trap"],Keep(41,"partial"),
            [Cancel(42,"closed","commit") EXCEPT !.mode="lost"],Keep(43,"closed"),
            Cancel(44,"closed","closed")>>
      [] k="tail" ->
          <<Keep(36,"waiting"),E(36,"page","waiting","capacity"),Partial,
            E(40,"page","partial","capacity"),Cancel(41,"closed","commit"),
            E(42,"page","closed","capacity"),Keep(43,"closed")>>
      [] k="surplus" ->
          <<E(36,"page","waiting","commit"),E(36,"page","waiting","capacity"),
            Partial,Keep(40,"partial"),E(End,"sweep","restExpired","commit")>>
      [] k="cutoff" -> <<E(At,"stage","blank","capacity")>>
      [] k \in {"prepare","dispatch","retrySend"} ->
          <<E(36,k,"waiting","capacity"),Partial,Cancel(40,"closed","commit")>>
      [] k="spend" -> <<Begin,E(36,"book","waiting","full"),E(37,"spend","waiting","funds"),
                        Partial,E(40,"spend","partial","funds"),Cancel(41,"closed","commit")>>
      [] k="pause" -> <<Begin,[AtRelease("paused") EXCEPT !.a.pause=TRUE],
                        E(40,"release","paused","closed")>>
      [] k="reset" -> <<Begin,[AtRelease("reset") EXCEPT !.a.reset=TRUE]>>
      [] k="disconnect" -> <<Begin,[AtRelease("detached") EXCEPT !.a.disconnect=TRUE]>>
      [] k="restDetach" -> <<Begin,Partial,[E(40,"hit","restDetach","commit") EXCEPT !.a.disconnect=TRUE]>>
      [] k="dry" -> <<Begin,AtRelease("dry"),Cancel(40,"dryClosed","commit")>>
      [] OTHER -> <<Begin,AtRelease(k),Again(42,k),Cancel(43,k,"closed")>>

\* Literal expected portfolio and fill vectors, independent of the
\* matching routine. The timestamps must be the actual commitment times.
Portfolio(tape,prices,cash,held,gross,fee,seller,bucket) ==
    [tape |-> tape, prices |-> prices, cash |-> cash, held |-> held, gross |-> gross,
     fee |-> fee, seller |-> seller, bucket |-> bucket]
Plan(x) ==
    CASE x \in {"partial","closed","restExpired","restDetach"} ->
         Portfolio(<<1>>,<<100000000>>,IF x="partial" THEN 48799000 ELSE 149900000,
                   IF x="partial" THEN 101101000 ELSE 0,100000000,100000,<<99950000,0,0>>,75000)
      [] x="later" ->
         Portfolio(<<1,3>>,<<100000000,101000000>>,48849500,0,201000000,150500,
                   <<99950000,0,100899000>>,150750)
      [] x="price" ->
         Portfolio(<<2,1>>,<<100000000,101000000>>,48799000,0,201000000,201000,
                   <<100949500,99950000,0>>,150750)
      [] x \in {"time","id"} ->
         Portfolio(IF x="time" THEN <<2,1>> ELSE <<1,2>>,<<100000000,100000000>>,
                   49800000,0,200000000,200000,<<99950000,99950000,0>>,150000)
      [] x \in {"waiting","dry"} ->
         Portfolio(<<>>,<<>>,47798000,202202000,0,0,<<0,0,0>>,0)
      [] OTHER -> Portfolio(<<>>,<<>>,250000000,0,0,0,<<0,0,0>>,0)
Phase(x) ==
    CASE x \in {"closed","dryClosed"} -> "cancelled"
      [] x \in {"partial","dry"} -> "resting"
      [] x \in {"price","time","id","later"} -> "filled"
      [] x="restExpired" -> "expired"
      [] x="restDetach" -> "detached"
      [] OTHER -> x
Exact(k,x,old,t,c) ==
    LET d == c.memory.venue
        j == c.memory.journal
        p == Plan(x)
        public == x \in {"partial","closed","restExpired","restDetach","later","dry","dryClosed",
                          "price","time","id"}
        release == IF ~public THEN 0 ELSE IF old.id=0 THEN t ELSE old.released
        stamps == IF x="later" THEN <<release,t>> ELSE [i \in DOMAIN p.tape |-> release]
        protected == CASE x="waiting" -> 2 [] x \in {"partial","dry"} -> 1 [] OTHER -> 0
    IN /\ d.phase=Phase(x) /\ d.key=(IF x="blank" THEN 0 ELSE 41)
       /\ d.created=(IF x="blank" THEN 0 ELSE At) /\ d.due=(IF x="blank" THEN 0 ELSE End)
       /\ d.original=(IF x="blank" THEN 0 ELSE 202202000)
       /\ d.cash=p.cash /\ d.held=p.held /\ d.units=Len(p.tape)
       /\ d.gross=p.gross /\ d.fee=p.fee /\ d.seller=p.seller
       /\ d.tape=p.tape /\ d.prices=p.prices /\ d.times=stamps
       /\ d.pool=p.bucket /\ d.treasury=p.bucket
       /\ d.cash+d.held+d.seller[1]+d.seller[2]+d.seller[3]+d.pool+d.treasury=250000000
       /\ d.units+d.stock[1]+d.stock[2]+d.stock[3]=3
       /\ \A i \in 1..3 : d.stock[i]=(IF i \in {p.tape[z] : z \in DOMAIN p.tape} THEN 0 ELSE 1)
       /\ d.released=release /\ d.id=(IF public THEN 3 ELSE 0)
       /\ d.head=(IF public THEN 3 ELSE 2) /\ d.slot=(IF x="waiting" THEN 1 ELSE 0)
       /\ d.head+d.slot<=3 /\ d.live=(CASE x="partial" -> 1 [] x="dry" -> 2 [] OTHER -> 0)
       /\ d.protected=protected /\ j.left>=Other+protected /\ j.calls=0
       /\ j.left+Len(c.history)=Left(k)
Init ==
    \E k \in Paths, r \in Races :
        /\ CASE k="releaseRace" -> TRUE
             [] k="publicRace" -> r \in PublicRaces
             [] OTHER -> r=[t |-> 14*Sec,active |-> FALSE,cancelFirst |-> FALSE]
        /\ s = [course |-> k,race |-> r,pc |-> 0,clock |-> C!Start({"venue"},0),
                chain |-> R!Start(Initial(k)), ok |-> TRUE]
Step ==
    /\ s.pc<Len(Schedule(s.course,s.race))
    /\ LET e == Schedule(s.course,s.race)[s.pc+1]
           before == s.chain.memory.venue
           clock == IF e.t=C!Now(s.clock,"venue") THEN s.clock ELSE C!Advance(s.clock,"venue",e.t)
           a == [e.a EXCEPT !.now=C!Now(clock,"venue"), !.owed=before.protected]
           result == IF a.op="keep" THEN Restore(s.course,s.chain) ELSE Execute(s.chain,a,e.mode,e.code)
           next == result.chain
       IN s' = [s EXCEPT !.pc=@+1, !.clock=clock, !.chain=next,
                !.ok=@ /\ result.ok /\ Exact(s.course,e.want,before,a.now,next)
                       /\ R!Replays(Initial(s.course),Owners,Reduce,next)]
Next == Step \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
StageRestSafety == s.ok /\ Bound
Done(k) == s.course=k /\ s.pc=Len(Schedule(k,s.race))
NeverWorked == ~Done("worked")
NeverRest == ~(s.course="worked" /\ s.pc=4 /\ s.chain.memory.venue.held=101101000
               /\ s.chain.memory.venue.cash=48799000 /\ s.chain.memory.venue.live=1)
NeverMark == ~Done("mark")
NeverProof == ~Done("proof")
NeverOwner == ~Done("owner")
NeverExpiry == ~Done("expiry")
NeverKeep == ~Done("keep")
NeverTail == ~(Done("tail") /\ s.chain.memory.journal.left=921)
NeverSurplus == ~(Done("surplus") /\ s.chain.memory.journal.left=921)
NeverCutoff == ~Done("cutoff")
NeverPrepare == ~Done("prepare")
NeverDispatch == ~Done("dispatch")
NeverRetrySend == ~Done("retrySend")
NeverSpend == ~Done("spend")
NeverPause == ~Done("pause")
NeverDisconnect == ~Done("disconnect")
NeverReset == ~Done("reset")
NeverRestDetach == ~Done("restDetach")
NeverDry == ~Done("dry")
NeverPrice == ~Done("price")
NeverTime == ~Done("time")
NeverId == ~Done("id")
NeverSealed == ~(Done("releaseRace") /\ s.race.cancelFirst /\ ~s.race.active
                 /\ s.race.t=14*Sec-1 /\ s.chain.memory.venue.phase="resting")
NeverFlight == ~(Done("releaseRace") /\ s.race.cancelFirst /\ s.race.active
                 /\ s.race.t=14*Sec /\ s.chain.memory.venue.phase="resting")
NeverBefore == ~(Done("releaseRace") /\ s.race.cancelFirst /\ ~s.race.active
                 /\ s.race.t=14*Sec /\ s.chain.memory.venue.id=0)
NeverAfter == ~(Done("releaseRace") /\ ~s.race.cancelFirst /\ s.race.active
                /\ s.race.t=14*Sec-1 /\ s.chain.memory.venue.phase="cancelled")
NeverStagedExpiry == ~(Done("releaseRace") /\ s.race.t=End /\ s.chain.memory.venue.phase="expired")
NeverLaterFill == ~(Done("publicRace") /\ s.race.t=End-1 /\ ~s.race.cancelFirst
                    /\ s.chain.memory.venue.cash=48849500)
NeverCancelFirst == ~(Done("publicRace") /\ s.race.t=End-1 /\ s.race.cancelFirst
                      /\ s.chain.memory.venue.cash=149900000)
NeverRestingExpiry == ~(Done("publicRace") /\ s.race.t=End /\ ~s.race.cancelFirst
                        /\ s.chain.memory.venue.phase="expired")
=============================================================================
