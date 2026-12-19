---------------------------- MODULE Rollover ----------------------------
EXTENDS Naturals, Sequences, FiniteSets
IC == INSTANCE ICRules
I == INSTANCE ICIngress
Q == INSTANCE ICQuery
M == INSTANCE ICManagement
U == INSTANCE ICInstall
R == INSTANCE Rechain

CONSTANT Fault
VARIABLE s
vars == <<s>>
Owners == <<"venue","reserve","maker">>
Cap == 8

\* Funded orders at one price and one timestamp. IDs are permanent.
\* A row's position is private to the current packed working set.
Order(id,who,key,side,size,left,closed,peer) ==
    [id |-> id, who |-> who, key |-> key, side |-> side, size |-> size,
     left |-> left, status |-> closed, peer |-> peer]
Ask(i,k,n,r) == Order(i,"A",k,"sell",n,r,IF r=0 THEN "filled" ELSE "open",0)
Buy(i,w,k) == Order(i,w,k,"buy",1,0,"filled",0)
FirstSeven == <<Ask(1,1,1,0),Buy(2,"B",1),Ask(3,3,1,0),Buy(4,"C",4),
                Ask(5,5,3,2),Buy(6,"B",6),Ask(7,7,2,2)>>
Eight == Append(FirstSeven,Order(8,"C",8,"buy",1,0,"cancelled",0))
StartRows(book) == CASE book="live" -> [i \in 1..Cap |-> Ask(i,i,1,1)]
                   [] book="packed" -> Eight
                   [] OTHER -> FirstSeven
\* Active executions are local references. The public/private archive
\* keeps both immutable identities and an independent global fill ID.
Ref(m,t) == [maker |-> m,taker |-> t]
Initial(book) ==
    [venue |-> [rows |-> StartRows(book), retired |-> <<>>,
                high |-> Len(StartRows(book)), cold |-> <<>>,
                hot |-> IF book="live" THEN <<>> ELSE <<Ref(1,2),Ref(3,4),Ref(5,6)>>,
                byId |-> {}, owned |-> {}, released |-> 0],
     reserve |-> [sends |-> 0], maker |-> [armed |-> FALSE]]
Both(v) == v.retired \o v.rows
Standing(rows) == SelectSeq(rows,LAMBDA r: r.status="open")
Terminal(rows) == SelectSeq(rows,LAMBDA r: r.status#"open")
Party(o) == [id |-> o.id,who |-> o.who,key |-> o.key]
Fill(i,m,t) == [id |-> i,at |-> 1,maker |-> Party(m),taker |-> Party(t)]
Translate(v) ==
    [i \in DOMAIN v.hot |-> Fill(i + (IF Fault = "resetFill" THEN 0 ELSE Len(v.cold)),
                             v.rows[v.hot[i].maker],v.rows[v.hot[i].taker])]
Tape(v) == v.cold \o Translate(v)

Orders(rows) == {<<rows[i].who,rows[i].id,rows[i].key>> : i \in DOMAIN rows}
Makers(xs) == {<<xs[i].maker.who,xs[i].id>> : i \in DOMAIN xs}
Takers(xs) == {<<xs[i].taker.who,xs[i].id>> : i \in DOMAIN xs}
Compact(v) ==
    LET live == Standing(v.rows)
        keep == CASE Fault = "reverse" -> [i \in DOMAIN live |-> live[Len(live)+1-i]]
                  [] Fault = "renumber" -> [i \in DOMAIN live |-> [live[i] EXCEPT !.id=i]]
                  [] OTHER -> live
        add == Terminal(v.rows)
        fresh == Translate(v)
        frozen == IF Fault = "rebind" /\ live# <<>> /\ fresh# <<>>
                  THEN [fresh EXCEPT ![1].maker = Party(live[1])] ELSE fresh
    IN [v EXCEPT !.rows = keep,
         !.retired = IF Fault = "drop" THEN @ ELSE @ \o add,
         !.byId = IF Fault = "orderIndex" THEN @ ELSE @ \cup Orders(add),
         !.owned = @ \cup Makers(frozen) \cup (IF Fault = "ownerIndex" THEN {} ELSE Takers(frozen)),
         !.hot = <<>>, !.cold = IF Fault = "erase" THEN frozen ELSE @ \o frozen]

Action(kind,who,key,size,peer) ==
    [kind |-> kind,who |-> who,key |-> key,size |-> size,peer |-> peer]
Trade == Action("buy","B",8,1,0)
Pair == Action("pair","B",8,1,9)
Open(k) == Action("sell","A",k,2,0)
Cancel == Action("cancel","A",7,0,0)
Consume == Action("buy","B",17,1,0)
Retired == Action("buy","B",1,1,0)
Command(book) == IF book="pair" THEN Pair ELSE Trade
Find(v,who,key) ==
    SelectSeq(Both(v),LAMBDA t: t.key=key /\ (t.who=who \/ Fault = "globalKey"))
\* An exact duplicate of a live or retained order never creates a record.
Repeat(v,a) ==
    LET old == Head(Find(v,a.who,a.key))
        same == /\ old.side=(IF a.kind="pair" THEN "sell" ELSE a.kind)
                /\ (old.size=a.size \/ Fault = "terms") /\ a.peer=old.peer
    IN IF Fault = "forget" /\ old \in {v.retired[i] : i \in DOMAIN v.retired}
       THEN R!Refuse("missing")
       ELSE IF same /\ Fault = "recordRetry" THEN R!Accept(v)
       ELSE R!Refuse(IF same THEN "replay" ELSE "conflict")

\* The first open ask wins an equal-price tie. Only one lot is taken.
Match(v,a,n) ==
    LET j == CHOOSE k \in DOMAIN v.rows :
                 v.rows[k].status="open" /\ (\A h \in 1..(k-1) : v.rows[h].status#"open")
        ask == v.rows[j]
        rem == ask.left-1
        updated == [ask EXCEPT !.left=rem, !.status=IF rem=0 THEN "filled" ELSE "open"]
        rows == [v.rows EXCEPT ![j]=updated]
    IN [v EXCEPT !.rows=Append(rows,Buy(n,a.who,a.key)),
                 !.hot=Append(@,Ref(j,Len(v.rows)+1)), !.high=n]
Fresh(v,a) ==
    LET width == IF a.kind="pair" THEN 2 ELSE 1
        need == Len(v.rows)+(IF Fault = "oneSlot" THEN 1 ELSE width)>Cap
        p == IF need THEN Compact(v) ELSE v
        n == IF Fault = "slotId" THEN Len(p.rows)+1 ELSE p.high+1
        sell == Order(n,a.who,a.key,"sell",1,0,"killed",a.peer)
        buy == Order(n+1,a.who,a.peer,"buy",1,0,"killed",a.key)
    IN CASE Len(p.rows)+width>Cap ->
                  IF Fault = "evict" THEN R!Accept([p EXCEPT !.rows=Tail(@)])
                  ELSE R!Refuse("full")
          [] a.kind="pair" -> R!Accept([p EXCEPT !.rows=@ \o <<sell,buy>>, !.high=n+1])
          [] a.kind="sell" -> R!Accept([p EXCEPT !.rows=Append(@,Ask(n,a.key,2,2)), !.high=n])
          [] OTHER -> R!Accept(Match(p,a,n))

RECURSIVE Held(_)
Held(xs) == IF xs= <<>> THEN 0 ELSE Head(xs).left + Held(Tail(xs))
Sweep(v,a) ==
    LET updated == [i \in DOMAIN v.rows |->
          LET t == v.rows[i] IN
          IF t.who=a.who /\ t.status="open" /\ (IF Fault = "slotCut" THEN i ELSE t.id)<=a.key
          THEN [t EXCEPT !.status="cancelled", !.left=0] ELSE t]
        refund == Held(v.rows)-Held(updated)
    IN IF refund=0 THEN R!Refuse("replay")
       ELSE R!Accept([v EXCEPT !.rows=updated, !.released=@+refund])
Reduce(owner,v,a) ==
    CASE owner="reserve" -> R!Accept(IF Fault = "external" THEN [v EXCEPT !.sends=@+1] ELSE v)
      [] owner="maker" -> R!Accept(v)
      [] a.kind="cancel" -> Sweep(v,a)
      [] Find(v,a.who,a.key)# <<>> -> Repeat(v,a)
      [] a.peer#0 /\ Find(v,a.who,a.peer)# <<>> -> R!Refuse("conflict")
      [] OTHER -> Fresh(v,a)

Turn(c,a,mode) ==
    LET envelope == I!Receive(I!Entry(10),1)
        result == R!Dispatch(c,Owners,a,Reduce,mode#"busy" \/ Fault = "admit",FALSE)
        returned == mode#"trap" \/ Fault = "late"
        fits == mode#"budget" \/ Fault = "budget"
        committed == IC!Commit(c,result.state,returned,fits)
        next == IF mode="trap" /\ Fault = "split"
                THEN [committed EXCEPT !.history=result.state.history] ELSE committed
        trap == mode \in {"trap","budget"}
        code == CASE trap -> "trap" [] result.kind="commit" -> "ok"
                   [] result.kind="busy" -> "busy" [] OTHER -> result.reason
        response == I!Respond(I!Start(envelope,1),1,IF trap THEN "rejected" ELSE "replied",code)
    IN [chain |-> next, framed |-> R!Frame(c,Owners,a,result),
        ingress |-> IF mode="lost" THEN I!Forget(response) ELSE response]

\* An independent unbounded flat reference for this fixture. It never uses
\* an active slot, archive offset or the candidate's compaction routine.
InitialFlat(book) ==
    [rows |-> StartRows(book), released |-> 0,
     fills |-> IF book="live" THEN <<>>
               ELSE <<Fill(1,Eight[1],Eight[2]),Fill(2,Eight[3],Eight[4]),Fill(3,Eight[5],Eight[6])>>,
     actions |-> <<>>]
Record(f,a) ==
    LET i == Len(f.rows)+1
        x == [f EXCEPT !.actions=Append(@,a)]
    IN CASE a=Pair ->
            [x EXCEPT !.rows=@ \o <<Order(8,"B",8,"sell",1,0,"killed",9),
                                         Order(9,"B",9,"buy",1,0,"killed",8)>>]
       [] a=Trade ->
            [x EXCEPT !.rows=Append([@ EXCEPT ![5].left=1],Buy(i,"B",8)),
                      !.fills=Append(@,Fill(4,Eight[5],Buy(i,"B",8)))]
       [] a=Cancel ->
            [x EXCEPT !.rows[5].left=0, !.rows[5].status="cancelled",
                      !.rows[7].left=0, !.rows[7].status="cancelled", !.released=3]
       [] a=Consume ->
            [x EXCEPT !.rows=Append([@ EXCEPT ![10].left=1],Buy(15,"B",17)),
                      !.fills=Append(@,Fill(5,Ask(10,11,2,2),Buy(15,"B",17)))]
       [] OTHER -> [x EXCEPT !.rows=Append(@,Ask(i,a.key,2,2))]
Checks(c,f) ==
    LET v == c.memory.venue
        all == Both(v)
        hot == v.rows
        ids == {all[i].id : i \in DOMAIN all}
    IN /\ c.history=f.actions /\ c.memory.reserve.sends=0
       /\ v.high=Len(f.rows) /\ ids=DOMAIN f.rows /\ Len(all)=v.high
       /\ \A i \in DOMAIN all : all[i]=f.rows[all[i].id]
       /\ \A i \in 2..Len(hot) : hot[i-1].id < hot[i].id
       /\ Standing(v.retired)= <<>> /\ Standing(hot)=Standing(f.rows)
       /\ Len(hot)<=Cap /\ Len(Standing(hot))+Len(v.hot)<=Len(hot)
       /\ v.released=f.released /\ Tape(v)=f.fills
       /\ v.byId=Orders(v.retired) /\ v.owned=Makers(v.cold) \cup Takers(v.cold)

\* Only the caller's own key and role appear. All trades share timestamp 1.
Own(id,key,maker) == [id |-> id, key |-> key, maker |-> maker, at |-> 1]
View(c,who) ==
    Q!Enter("Spec",[venue |-> Q!Image(1,TRUE,c.memory.venue)],
                    "query","venue",who,"ordinary")
Smallest(a,b) == IF a<b THEN a ELSE b
Page(c,who,after,through,limit) ==
    LET q == View(c,who)
        tape == Tape(q.work)
        high == IF through=0 \/ Fault = "window" THEN Len(tape) ELSE through
        code == CASE Fault # "cursor" /\ (after>high \/ high>Len(tape)) -> 2
                  [] Fault # "limit" /\ limit \notin 1..200 -> 5
                  [] OTHER -> 0
        belongs(t) == IF t.id<=Len(q.work.cold)
                      THEN <<q.sender,t.id>> \in q.work.owned
                      ELSE t.maker.who=q.sender \/ t.taker.who=q.sender
        matches == SelectSeq(tape,LAMBDA t:
             (t.id>after \/ (Fault = "include" /\ t.id=after)) /\ t.id<=high
             /\ (Fault = "foreign" \/ belongs(t))
             /\ (Fault # "timestamp" \/ after=0 \/ t.at>1))
        side(t) == IF t.maker.who=q.sender THEN t.maker ELSE t.taker
        n == Smallest(limit,Len(matches))
        rows == [i \in 1..n |-> LET f == matches[i] IN
                 Own(f.id,IF Fault = "private" THEN f.maker.id+100 ELSE side(f).key,
                     f.maker.who=q.sender)]
    IN IF code#0 THEN [code |-> code,high |-> 0,rows |-> <<>>,more |-> FALSE,next |-> 0,gap |-> FALSE]
       ELSE [code |-> 0, high |-> high, rows |-> rows,more |-> Len(matches)>n,
             gap |-> Fault = "falseGap" /\ n>0 /\ rows[1].id>after+1,
             next |-> IF n=0 THEN (IF Fault = "emptyCursor" THEN 0 ELSE after) ELSE rows[n].id]
ExpectedPage(id,key,more,high) ==
    [code |-> 0,high |-> high,rows |-> <<Own(id,key,FALSE)>>,more |-> more,next |-> id,gap |-> FALSE]

\* Account exports also need a matching revision and caller-owned cursors.
\* A retained older order can retire later, below an already observed ID.
Archive(c,who,revision,afterOrder,afterFill) ==
    LET q == View(c,who)
        own == {x \in q.work.byId : x[1]=q.sender}
        orders == {x[2] : x \in own}
        fills == {x[2] : x \in {k \in q.work.owned : k[1]=q.sender}}
        valid == (afterOrder=0 \/ afterOrder \in orders) /\ (afterFill=0 \/ afterFill \in fills)
        code == CASE q.sender="D" -> 2
                  [] Fault # "revision" /\ revision#Len(c.history) -> 10
                  [] Fault # "ownerCursor" /\ ~valid -> 2
                  [] OTHER -> 0
        next(xs,cursor) ==
            LET later == {i \in xs : i>cursor}
            IN IF later={} THEN 0 ELSE CHOOSE i \in later : \A k \in later : i<=k
    IN IF code#0 THEN [code |-> code,order |-> 0,fill |-> 0]
       ELSE [code |-> 0,order |-> next(orders,afterOrder),fill |-> next(fills,afterFill)]

Matches(c,f) == Checks(c,f) /\ R!Replays(Initial(s.book),Owners,Reduce,c)
Init ==
    \E b \in {"packed","live","pair","warm"} :
        s=[book |-> b, stage |-> "start", chain |-> R!Start(Initial(b)), flat |-> InitialFlat(b),
           mode |-> "", page |-> [next |-> 0,high |-> 0], upgrade |-> "", ok |-> TRUE]
OpenPage ==
    /\ s.stage="start"
    /\ LET p == Page(s.chain,"B",0,0,1)
           expected == IF s.book="live" THEN p.code=0 /\ p.rows= <<>> /\ ~p.more /\ p.high=0
                       ELSE p=ExpectedPage(1,1,TRUE,3)
       IN s'=[s EXCEPT !.stage="read", !.page=p, !.ok=expected]

Send(a,mode,want,next) ==
    LET r == Turn(s.chain,a,mode)
        acknowledged == IF mode="lost" THEN r.ingress.status="done"
                        ELSE r.ingress.payload=want
    IN [s EXCEPT !.stage=next, !.chain=r.chain, !.mode=IF s.stage="read" THEN mode ELSE @,
             !.flat=IF want="ok" THEN Record(@,a) ELSE @,
             !.ok=@ /\ r.framed /\ acknowledged]
Submit ==
    /\ s.stage="read"
    /\ \E mode \in {"normal","busy","trap","budget","lost"} :
        /\ mode="normal" \/ s.book="packed"
        /\ LET want == CASE s.book="live" -> "full" [] mode="busy" -> "busy"
                         [] mode \in {"trap","budget"} -> "trap" [] OTHER -> "ok"
           IN s'=Send(Command(s.book),mode,want,"sent")

\* KEEP preserves the Nyxus heap. Rejecting the restore hook rolls back
\* the provisional hook's writes, including the candidate's empty data.
Target == M!Target("venue","subnet",M!Policy({"controller"},{},{},FALSE),0)
Code(id) == U!Code(id,"private",1,1,R!Start(Initial("warm")),0)
Post(image) == U!Hook(IF Fault = "wipe" THEN [image EXCEPT !.heap=R!Start(Initial("warm"))]
                      ELSE image, TRUE)
Reject(image) == U!Hook([image EXCEPT !.heap=R!Start(Initial("warm"))],FALSE)
Fits(image) == TRUE
Restart ==
    /\ s.stage="sent"
    /\ \E kind \in {"keep","failed"} :
       /\ kind="keep" \/ (s.book="packed" /\ s.mode="normal")
       /\ LET base == [U!Empty("venue",0) EXCEPT !.installed=TRUE, !.code=Code("old"),
                                             !.heap=s.chain, !.pages=1]
              install(hook(_)) == U!Apply(base,Target,"controller",U!Request("upgrade","keep",FALSE),
                                           Code("new"),"Replica",U!Pass,U!Pass,U!Pass,hook,Fits)
              r == IF kind="keep" THEN install(Post) ELSE install(Reject)
              valid == IF kind="keep" THEN r.outcome="ok" /\ r.image.version=1
                       ELSE r.outcome="post" /\ r.image=base
          IN s'=[s EXCEPT !.stage="restored", !.chain=r.image.heap, !.upgrade=kind,
                          !.ok=@ /\ valid]
Recover ==
    /\ s.stage="restored"
    /\ LET expected == CASE s.book="live" -> "full"
                         [] s.mode \in {"normal","lost"} -> "replay"
                         [] OTHER -> "ok"
       IN s'=Send(Command(s.book),"normal",expected,"recovered")
ContinuePage ==
    /\ s.stage="recovered" /\ s.book#"live"
    /\ LET old == Page(s.chain,"B",s.page.next,s.page.high,1)
           fresh == Page(s.chain,"B",3,0,1)
           guest == Page(s.chain,"D",0,0,1)
           high == IF s.book="pair" THEN 3 ELSE 4
           ok == /\ old=ExpectedPage(3,6,FALSE,3)
                 /\ (IF s.book="pair" THEN fresh.rows= <<>> /\ fresh.high=3
                    ELSE fresh=ExpectedPage(4,8,FALSE,4))
                 /\ guest.rows= <<>> /\ ~guest.more
                 /\ Page(s.chain,"B",high+1,0,1).code=2 /\ Page(s.chain,"B",3,1,1).code=2
                 /\ Page(s.chain,"B",0,high+1,1).code=2
                 /\ Page(s.chain,"B",0,0,0).code=5 /\ Page(s.chain,"B",0,0,201).code=5
                 /\ Page(s.chain,"B",high,0,200).next=high
        IN s'=[s EXCEPT !.stage="paged", !.ok=@ /\ ok]
Replay ==
    /\ s.stage="paged"
    /\ s'=Send(Retired,"normal","replay","replayed")
Changed ==
    /\ s.stage="replayed"
    /\ s'=Send([Retired EXCEPT !.size=2],"normal","conflict","changed")
Newer ==
    /\ s.stage="changed" /\ s.book="packed" /\ s.mode="normal" /\ s.upgrade="keep"
    /\ s'=Send(Open(11),"normal","ok","newer")
CancelOld ==
    /\ s.stage="newer"
    /\ s'=Send(Cancel,"normal","ok","cancelled")
Again ==
    /\ s.stage="cancelled"
    /\ s'=Send(Cancel,"normal","replay","repeat")
Refill ==
    /\ s.stage="repeat" /\ Len(s.flat.rows)<14
    /\ s'=Send(Open(Len(s.flat.rows)+2),"normal","ok","repeat")
SecondRoll ==
    /\ s.stage="repeat" /\ Len(s.flat.rows)=14
    /\ s'=Send(Consume,"normal","ok","second")
ReadArchive ==
    /\ s.stage="second"
    /\ LET c == s.chain
           rev == Len(c.history)
           old == Page(c,"B",1,3,200)
           last == Page(c,"B",3,0,200)
           rows == <<Own(4,8,FALSE),Own(5,17,FALSE)>>
           ok == /\ old=ExpectedPage(3,6,FALSE,3)
                 /\ last=[code |-> 0,high |-> 5,next |-> 5,rows |-> rows,more |-> FALSE,gap |-> FALSE]
                 /\ Page(c,"B",2,3,1)=ExpectedPage(3,6,FALSE,3)
                 /\ Page(c,"A",3,0,1).rows= <<Own(4,5,TRUE)>>
                 /\ Archive(c,"B",rev,6,3)=[code |-> 0,order |-> 9,fill |-> 4]
                 /\ Archive(c,"A",rev,3,2)=[code |-> 0,order |-> 5,fill |-> 3]
                 /\ Archive(c,"B",rev-1,6,3).code=10
                 /\ Archive(c,"B",rev,5,3).code=2 /\ Archive(c,"B",rev,6,2).code=2
                 /\ Archive(c,"D",rev,0,0).code=2
       IN s'=[s EXCEPT !.stage="checked", !.ok=@ /\ ok]
Next == OpenPage \/ Submit \/ Restart \/ Recover \/ ContinuePage \/ Replay \/ Changed
        \/ Newer \/ CancelOld \/ Again \/ Refill \/ SecondRoll \/ ReadArchive \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
RolloverSafety == s.ok /\ Matches(s.chain,s.flat)

NeverRoll == ~(s.stage="sent" /\ s.book="packed" /\ s.mode="normal"
               /\ Len(s.chain.memory.venue.cold)=3 /\ s.chain.memory.venue.high=9)
NeverWarm == ~(s.stage="sent" /\ s.book="warm" /\ Len(s.chain.memory.venue.hot)=4)
NeverPair == ~(s.stage="sent" /\ s.book="pair" /\ Len(s.chain.memory.venue.retired)=5)
NeverFull == ~(s.stage="sent" /\ s.book="live" /\ s.flat.actions= <<>>)
NeverBusy == ~(s.stage="sent" /\ s.mode="busy" /\ s.flat.actions= <<>>)
NeverTrap == ~(s.stage="sent" /\ s.mode="trap" /\ s.flat.actions= <<>>)
NeverBudget == ~(s.stage="sent" /\ s.mode="budget" /\ s.flat.actions= <<>>)
NeverLost == ~(s.stage="sent" /\ s.mode="lost" /\ Len(s.flat.actions)=1)
NeverFailed == ~(s.stage="restored" /\ s.upgrade="failed")
NeverKeep == ~(s.stage="restored" /\ s.mode="normal" /\ s.book="packed" /\ s.upgrade="keep")
NeverLostRetry == ~(s.stage="recovered" /\ s.mode="lost" /\ Len(s.flat.actions)=1)
NeverTrapRetry == ~(s.stage="recovered" /\ s.mode="trap" /\ Len(s.flat.actions)=1)
NeverWindow == ~(s.stage="paged" /\ s.book="packed" /\ s.mode="normal")
NeverReplay == ~(s.stage="replayed" /\ s.book="packed")
NeverConflict == ~(s.stage="changed" /\ s.book="packed")
NeverWatermark == ~(s.stage="cancelled" /\ s.chain.memory.venue.released=3)
NeverAgain == ~(s.stage="repeat" /\ Len(s.flat.rows)=10 /\ s.chain.memory.venue.released=3)
NeverSecond == ~(s.stage="second" /\ Len(s.chain.memory.venue.cold)=4 /\ s.chain.memory.venue.high=15)
NeverArchive == ~(s.stage="checked" /\ Len(s.chain.memory.venue.cold)=4)
=============================================================================
