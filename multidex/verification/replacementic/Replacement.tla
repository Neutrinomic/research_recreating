----------------------------- MODULE Replacement -----------------------------
EXTENDS Integers, Sequences
IC == INSTANCE ICRules
I == INSTANCE ICIngress
K == INSTANCE ICInstall
R == INSTANCE Rechain
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* R-10. An order replacement is a single IC update with two business
\* decisions. Under the proposed rule, one immutable action captures both.
Owners == <<"venue","reserve","maker">>
Terms(w,q,p,t) == [who |-> w, old |-> 20, key |-> 21, qty |-> q, price |-> p, due |-> t]
Small == Terms(1,1,11,30)
Big == Terms(1,2,10,30)
Other == Terms(2,1,10,30)
Result(c,x,y) == [code |-> c, cancelled |-> x, placed |-> y]
No(c) == Result(c,FALSE,FALSE)
Done(c) == Result(c,TRUE,c=0)
Stored(b,v,r) == [body |-> b, tag |-> v, result |-> r]
Empty == Stored(Terms(0,0,0,0),0,No(8))
Bo == Stored(Other,0,Done(0))
Legacy == Stored(Small,0,Done(0))
\* Integer model atoms. Uncrossed buy of one lot at p costs 1000*p plus
\* one part per thousand reserved for the fee. Neither reserve is spent.
Cost(b) == b.qty*b.price*1001
Cash == 15000
OldHold == 10010
Pool == 15000
OtherPool == 9000
PoolRights(d) == (IF d.pool[1]>0 THEN 1 ELSE 0)+(IF d.pool[2]>0 THEN 1 ELSE 0)
Remaining(c) == 1024+2+s.test.room-Len(c.history)
Available(c) == Remaining(c)-1024-PoolRights(c.memory.venue)
Initial(t) ==
    LET placed == t.start="linked"
        live == t.start \notin {"linked","orphan"}
        hold == IF live THEN OldHold ELSE IF placed THEN 11011 ELSE 0
    IN [venue |-> [free |-> <<Cash-hold,1000>>,held |-> <<hold,10010>>,
                 locked |-> <<501,101>>,pool |-> <<Pool,OtherPool>>,fees |-> 17,
                 old |-> live, next |-> placed, paused |-> t.start="paused", full |-> t.start="capacity",
                 keyOwner |-> IF t.start="pool" THEN "pool" ELSE "",
                 saved |-> <<IF placed THEN Legacy ELSE Empty,Bo>>,
                 tip |-> IF placed THEN 41 ELSE 40],
        reserve |-> 7,maker |-> 0,ledgers |-> <<1,2,3,4,5>>]
D == s.chain.memory.venue
Find(d,w) == IF w \in {1,2} THEN d.saved[IF Fault = "owner" /\ d.saved[1].tag>0 THEN 1 ELSE w] ELSE Empty
Cmd(k,b,v,now) == [op |-> k, body |-> b, tag |-> v, now |-> now]
Replace(b,v,now) == Cmd("replace",b,v,now)
Exit(w) == Cmd("exit",Terms(w,0,0,0),0,0)
\* Distinct bound return keys, one per owner. The projection elides those
\* keys. All nonreturn competitors below target Alice's successor key.
Use(k) == Cmd(k,Big,0,0)
Cross == {"order","post","batch","payment","pull","claim","stage","swapA","swapB",
          "closeOrder","createPool","fundPool","returnPool","closePool","replaceOther"}
BodyEqual(r,y) == r.body=y \/ (Fault = "terms" /\ r.tag>0)
\* Tag 2 introduces an even tick. Tag 0 denotes a linked legacy success.
Code(d,a) ==
    LET b == a.body
    IN IF d.paused THEN 3
       ELSE IF a.now >= b.due THEN 12
       ELSE IF a.tag=2 /\ b.price%2=1 THEN 5
       ELSE IF Cost(b)>d.free[1]+d.held[1] THEN 6
       ELSE IF d.full THEN 7 ELSE 0

Try(d,a) ==
    LET b == a.body
        r == IF b.key=21 THEN Find(d,b.who) ELSE Empty
        c == Code(d,a)
        kept == IF c=0 THEN Cost(b) ELSE 0
        row == Stored(b,a.tag,Done(c))
        close == [d EXCEPT !.old = FALSE, !.held[1] = 0, !.free[1] = @+d.held[1]]
        after == [close EXCEPT !.next = c=0, !.free[1] = @-kept, !.held[1] = kept,
                   !.tip = IF c=0 \/ Fault = "phantom" THEN @+1 ELSE @,
                   !.saved[1] = IF c#0 /\ Fault = "forget" THEN @ ELSE row,
                   !.locked[1] = IF Fault = "lock" THEN 0 ELSE @,
                   !.fees = IF Fault = "fee" THEN @+1 ELSE @]
    IN IF b.who \notin {1,2} THEN R!Refuse(No(8))
       ELSE IF r#Empty /\ ~(Fault = "repeat" /\ c=0 /\ r.result.code=6)
       THEN R!Refuse(IF ~BodyEqual(r,b) THEN No(10)
              ELSE IF Fault = "reprice" /\ a.tag#r.tag /\ r.tag=1 THEN Done(c)
              ELSE IF Fault = "generic" /\ r.result.code#0 THEN No(13)
              ELSE r.result)
       ELSE IF b.who#1 \/ b.old#20 THEN R!Refuse(No(8))
       ELSE IF d.keyOwner#"" /\ b.key=21 /\ Fault # "occupied" THEN R!Refuse(No(10))
       ELSE IF ~d.old /\ ~(Fault = "repeat" /\ r#Empty)
            THEN R!Refuse(IF Fault = "guess" /\ d.saved[1]=Empty THEN Done(6) ELSE No(13))
       ELSE IF Fault = "busy" /\ c=7 THEN R!Refuse(No(7))
       ELSE IF Fault = "reject" /\ c#0 THEN R!Refuse(No(c))
       ELSE R!Accept(IF Fault = "partial" /\ c#0 THEN [after EXCEPT !.old = TRUE] ELSE after)

Venue(d,a) ==
    LET w == a.body.who
    IN IF a.op="replace" THEN Try(d,a)
       ELSE IF a.op="exit" THEN R!Accept([d EXCEPT !.free[w] = @+d.pool[w], !.pool[w] = 0])
       ELSE IF a.op="resume" THEN R!Accept([d EXCEPT !.paused = FALSE])
       ELSE IF a.op="cancel" THEN R!Accept([d EXCEPT !.next = FALSE, !.held[1] = 0,
                                                       !.free[1] = @+d.held[1]])
       ELSE IF a.op \in Cross /\ d.saved[1]#Empty
               /\ ~(d.saved[1].tag>0 /\ a.op="swapB" /\ Fault = "peer")
               /\ ~(d.saved[1].tag>0 /\ a.op="closePool" /\ Fault = "poolKey")
               /\ ~(d.saved[1].tag>0 /\ a.op="payment" /\ Fault = "payment")
               /\ ~(d.saved[1].tag>0 /\ a.op="stage" /\ Fault = "stage")
            THEN R!Refuse(No(10))
            ELSE R!Accept([d EXCEPT !.keyOwner = a.op])
Reduce(owner,d,a) ==
    IF owner="venue" THEN Venue(d,a)
    ELSE IF owner="maker" /\ a.op="replace" THEN
      IF a.now=19 THEN R!Refuse(No(12))
      ELSE R!Accept(IF Fault = "timer" THEN d+1 ELSE a.now)
    ELSE R!Accept(IF Fault = "reserve" /\ a.op="replace" THEN d+1 ELSE d)

\* A late arm refusal occurs after venue preparation but before commit.
\* A busy result must leave the parent live for a later explicit request.
Dispatch(c,a,mode) ==
    LET admitted == IF a.op="exit" THEN Fault # "exit" \/ c.memory.venue.saved[1].tag=0
                    ELSE IF mode="barrier" THEN Fault = "barrier"
                    ELSE Available(c)>0 \/ Fault = "capacity"
        r == R!Dispatch(c,Owners,a,Reduce,admitted,mode="store")
        trap == mode \in {"store","trap"}
        n == IC!Commit(c,r.state,~trap \/ Fault = "trap",mode#"budget" \/ Fault = "budget")
        answer == IF trap \/ mode="budget" THEN No(99)
                  ELSE IF r.kind="busy" THEN No(7)
                  ELSE IF r.kind="refusal" THEN r.reason
                  ELSE IF a.op="replace" THEN n.memory.venue.saved[1].result ELSE No(0)
        e == I!Start(I!Receive(I!Entry(100),0),1)
        reply == I!Respond(e,2,IF answer=No(99) THEN "rejected" ELSE "replied",answer)
        gone == I!Forget(reply)
    IN [chain |-> n,reply |-> answer,
        ok |-> R!Frame(c,Owners,a,r) /\ reply.payload=answer /\ gone.status="done"
                 /\ I!Receive(gone,3)=gone /\ I!Receive(I!Prune(gone,101),102).status="absent"]
Probe(a,answer) ==
    LET x == Dispatch(s.chain,a,"normal")
    IN x.ok /\ x.reply=answer /\ x.chain=s.chain

\* The action script is the independent expected receipt. Never infer a
\* result from balances or a closed predecessor. E is the observed reply
\* before ICIngress loses it, and saved is durable across the KEEP.
Step(k,b,e) == [kind |-> k, body |-> b, expected |-> e]
Act(k) == Step(k,Small,No(0))
Place(b,c) == Step("replace",b,Done(c))
Replay(b,c) == Step("retry",b,Done(c))
Fail(b,c) == Step("refuse",b,No(c))
Read(b,c) == Step("read",b,Done(c))
TrySmall == Place(Small,0)
TryBig == Place(Big,6)
Upgrade == Act("keep")
Return == Act("exit")
Hard == [Small EXCEPT !.due = 10]
Later == Act("later")
Change == [Big EXCEPT !.qty = 1]
Case(n,v,k,room,steps) == [id |-> n, version |-> v, start |-> k,room |-> room, path |-> steps]
Fresh(n,steps) == Case(n,1,"live",4,steps)
\* Independent order oracle over all 4! arrival orders. Both requests
\* claim key 21. The first takes the key even when placement fails.
Moves == {"big","small","return","upgrade"}
Schedules == {p \in [1..4 -> Moves] : {p[i] : i \in 1..4}=Moves}
Race(p) ==
    LET i(m) == CHOOSE j \in 1..4 : p[j]=m
        first == IF i("big") < i("small") THEN Big ELSE Small
        code == IF first=Big THEN IF i("return")<i("big") THEN 0 ELSE 6
                ELSE IF i("upgrade")<i("small") THEN 5 ELSE 0
        attempt(b) == IF b=first THEN Place(b,code) ELSE Fail(b,10)
        event(m) == CASE m="big" -> attempt(Big)
                      [] m="small" -> attempt(Small)
                      [] m="return" -> Return
                      [] OTHER -> Upgrade
    IN Fresh("race",[j \in 1..4 |-> event(p[j])] \o <<Read(first,code),Replay(first,code)>>)
Tests == {Race(p): p \in Schedules} \cup {
    Fresh("funds",<<TryBig,Return,Upgrade,Read(Big,6),Replay(Big,6)>>),
    Fresh("tick",<<TrySmall,Upgrade,Later,Read(Small,0),Replay(Small,0)>>),
    Fresh("expired",<<Place(Hard,12),Upgrade,Read(Hard,12),Replay(Hard,12)>>),
    Case("pause",1,"paused",2,<<Place(Big,3),Act("resume"),Upgrade,Replay(Big,3)>>),
    Case("declined",1,"capacity",1,<<Place(Small,7),Upgrade,Read(Small,7),Replay(Small,7)>>),
    Fresh("newRule",<<Upgrade,Place(Small,5),Read(Small,5),Replay(Small,5)>>),
    Fresh("busy",<<Step("barrier",Big,No(7)),Upgrade,Return,Place(Big,0),Read(Big,0)>>),
    Fresh("maker",<<Step("late",Big,No(12)),Return,Place(Big,0)>>),
    Fresh("store",<<Step("store",Small,No(99)),Upgrade,Place(Small,5)>>),
    Fresh("trap",<<Step("trap",Big,No(99)),Return,Place(Big,0)>>),
    Fresh("budget",<<Step("budget",Big,No(99)),TryBig>>),
    Fresh("rollback",<<TryBig,Act("rejectKeep"),Read(Big,6),Upgrade,Replay(Big,6)>>),
    Fresh("stale",<<Act("missing"),TryBig,Upgrade,Read(Big,6),Act("stale")>>),
    Fresh("conflict",<<TryBig,Upgrade,Fail(Change,10),Replay(Big,6)>>),
    Fresh("cancel",<<TrySmall,Act("cancel"),Upgrade,Replay(Small,0)>>),
    Case("tail",1,"live",0,<<Step("barrier",Big,No(7)),Fail(Big,7),Return,Fail(Big,7)>>),
    Case("last",1,"live",1,<<TryBig,Return,Upgrade,Replay(Big,6)>>),
    Case("orphan",0,"orphan",2,<<Upgrade,Fail(Big,13),Return,Act("missing"),Fail(Big,13)>>),
    Case("linked",0,"linked",2,<<Upgrade,Read(Small,0),Replay(Small,0),Fail(Big,10)>>),
    Case("occupied",1,"pool",1,<<Fail(Big,10),Upgrade,Fail(Big,10)>>)}
Init ==
    \E t \in Tests :
      s=[test |-> t, pc |-> 1, chain |-> R!Start(Initial(t)), version |-> t.version,
         now |-> 10, seen |-> Empty, checked |-> FALSE, ok |-> TRUE]
T == s.test
Running == s.pc <= Len(T.path)
Move == T.path[s.pc]
Advance == [s EXCEPT !.pc = @+1]

\* Preflight, admitted, and AFTER-commit reply loss occur in a single
\* synchronous IC update. The immutable input includes rule and time.
Request ==
    /\ Running /\ Move.kind \in {"replace","retry","refuse","barrier","late","store","trap","budget"}
    /\ LET k == Move.kind
           w == k="replace"
           b == Move.body
           a == Replace(b,s.version,IF k="late" THEN 19 ELSE s.now)
           x == Dispatch(s.chain,a,k)
           amount == IF Move.expected.placed THEN b.qty*b.price*1001 ELSE 0
           after == [D EXCEPT !.old = FALSE, !.next = Move.expected.placed,
                     !.held[1] = amount, !.free[1] = @+D.held[1]-amount,
                     !.tip = IF Move.expected.placed THEN @+1 ELSE @,
                     !.saved[1] = Stored(b,s.version,Move.expected)]
           expected == IF w THEN [s.chain EXCEPT !.history = Append(@,a),
                           !.memory.venue = after, !.memory.maker = s.now]
                       ELSE s.chain
       IN s' = [Advance EXCEPT !.chain = x.chain,
                 !.ok = @ /\ x.ok /\ x.reply = Move.expected /\ x.chain=expected]
Observe ==
    /\ Running /\ Move.kind \in {"read","missing","stale"}
    /\ LET r == Find(D,1)
           late == Move.kind="stale"
           view == IF late /\ Fault = "stale" THEN Empty ELSE IF late THEN s.seen ELSE r
       IN s' = [Advance EXCEPT !.seen = view, !.checked = Move.kind#"missing",
                 !.ok = @ /\ (IF Move.kind="missing" THEN r=Empty
                              ELSE IF late THEN s.checked
                              ELSE r.body=Move.body /\ r.result=Move.expected)]
ChangeState ==
    /\ Running /\ Move.kind \in {"exit","resume","cancel"}
    /\ LET k == Move.kind
           a == IF k="exit" THEN Exit(1) ELSE Use(k)
           x == Dispatch(s.chain,a,"normal")
           expected == CASE k="exit" -> [D EXCEPT !.pool[1]=0, !.free[1]=@+D.pool[1]]
                         [] k="cancel" -> [D EXCEPT !.held[1]=0, !.free[1]=@+D.held[1], !.next=FALSE]
                         [] OTHER -> [D EXCEPT !.paused=FALSE]
       IN s' = [Advance EXCEPT !.chain=x.chain,
             !.ok = @ /\ x.ok /\ x.reply=No(0)
                  /\ x.chain=[s.chain EXCEPT !.history=Append(@,a), !.memory.venue=expected]]
LaterClock ==
    /\ Running /\ Move.kind="later" /\ s'=[Advance EXCEPT !.now=31]

\* Symbolic one-page private heap containing the checkpoint and suffix.
CodeImage(v) == K!Code(v,"private",1,2,0,0)
Image == [K!Empty("exchange",0) EXCEPT !.installed=TRUE, !.code=CodeImage(s.version),
            !.version=1+s.version, !.pages=1, !.heap=s.chain]
Post(x) ==
    LET changed == IF Fault = "drop" THEN [x EXCEPT !.heap.memory.venue.saved[1] = Empty]
                   ELSE IF Fault = "retag" /\ x.heap.memory.venue.saved[1]#Empty THEN
                        [x EXCEPT !.heap.memory.venue.saved[1].tag=x.code.id]
                   ELSE x
    IN K!Hook(changed,Move.kind="keep" \/ Fault = "post")
Fits(x) == x.pages=1
Keep ==
    /\ Running /\ Move.kind \in {"keep","rejectKeep"}
    /\ LET target == [id |-> "exchange",policy |-> [controllers |-> {"controller"}]]
           result == K!Apply(Image,target,"controller",K!Request("upgrade","keep",FALSE),
                 CodeImage(s.version+1),"Spec",K!Pass,K!Pass,K!Pass,Post,Fits)
           ok == Move.kind="keep"
           expected == IF ok THEN [Image EXCEPT !.version=@+1, !.code=CodeImage(s.version+1)] ELSE Image
       IN s'=[Advance EXCEPT !.chain=result.image.heap, !.version=result.image.code.id,
                !.ok = @ /\ result.image=expected /\ result.outcome=(IF ok THEN "ok" ELSE "post")]
Next == Request \/ Observe \/ ChangeState \/ LaterClock \/ Keep \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Actively test return dispatch at EVERY prefix, including after all
\* ordinary space is gone. Check both exit orders and both journals.
Released(c,w) ==
    IF c.memory.venue.pool[w]=0 THEN [chain |-> c, ok |-> TRUE]
    ELSE LET x == Dispatch(c,Exit(w),"normal")
             expected == [c EXCEPT !.history=Append(@,Exit(w)),
                           !.memory.venue.free[w]=@+c.memory.venue.pool[w],
                           !.memory.venue.pool[w]=0]
         IN [chain |-> x.chain, ok |-> x.ok /\ x.reply=No(0) /\ x.chain=expected]
Returns(w) ==
    LET x == Released(s.chain,w)
        y == Released(x.chain,3-w)
    IN x.ok /\ y.ok /\ Remaining(y.chain)>=1024 /\ y.chain.memory.venue.pool= <<0,0>>
       /\ R!Replays(Initial(T),Owners,Reduce,y.chain)

\* A conflict takes precedence over current price, time and capacity,
\* even for an unrelated payment or the second key of a routed order.
Guarded ==
    LET r == D.saved[1]
        b == r.body
        changed == {[b EXCEPT !.qty=@+1],[b EXCEPT !.price=@+1],
                    [b EXCEPT !.due=@+1],[b EXCEPT !.old=@+1]}
    IN IF r=Empty THEN TRUE ELSE
       /\ Probe(Replace(b,s.version,s.now),r.result)
       /\ Probe(Replace([b EXCEPT !.key=22],s.version,s.now),No(13))
       /\ \A a \in changed : Probe(Replace(a,s.version,s.now),No(10))
       /\ \A k \in Cross : Probe(Use(k),No(10))
ReplacementSafety ==
    /\ s.ok
    /\ D.saved[2]=Bo /\ Find(D,2)=Bo /\ Find(D,3)=Empty
    /\ Probe(Replace(Other,s.version,s.now),Done(0))
    /\ (s.checked => s.seen=D.saved[1] /\ s.seen#Empty)
    /\ (T.start="orphan" => ~D.old /\ ~D.next /\ D.saved[1]=Empty)
    /\ D.locked= <<501,101>> /\ D.fees=17 /\ D.held[2]=10010 /\ D.free[2]=1000
    /\ D.free[1]+D.held[1]+D.pool[1]=Cash+Pool /\ D.free[1]>=0
    /\ (D.old => D.held[1]=OldHold /\ D.saved[1]=Empty)
    /\ (D.next => ~D.old /\ D.saved[1].result=Done(0) /\ D.held[1]=Cost(D.saved[1].body))
    /\ (~D.old /\ ~D.next => D.held[1]=0)
    /\ D.tip=(IF D.saved[1].result.placed THEN 41 ELSE 40)
    /\ Available(s.chain)>=0 /\ R!Replays(Initial(T),Owners,Reduce,s.chain)
    /\ Guarded /\ Returns(1) /\ Returns(2)
Finished(n) == T.id=n /\ ~Running
NeverFunds == ~Finished("funds")
NeverTick == ~Finished("tick")
NeverExpired == ~Finished("expired")
NeverPaused == ~Finished("pause")
NeverDeclined == ~Finished("declined")
NeverNewRule == ~Finished("newRule")
NeverBusy == ~Finished("busy")
NeverMaker == ~Finished("maker")
NeverStore == ~Finished("store")
NeverTrap == ~Finished("trap")
NeverBudget == ~Finished("budget")
NeverRollback == ~Finished("rollback")
NeverStale == ~Finished("stale")
NeverConflict == ~Finished("conflict")
NeverCancel == ~Finished("cancel")
NeverTail == ~Finished("tail")
NeverLast == ~Finished("last")
NeverOrphan == ~Finished("orphan")
NeverLinked == ~Finished("linked")
NeverOccupied == ~Finished("occupied")
NeverRaceFailed == ~(Finished("race") /\ D.saved[1].result=Done(6) /\ T.path[1]=TryBig
                      /\ T.path[2]=Upgrade /\ T.path[3]=Return)
NeverRaceWon == ~(Finished("race") /\ D.saved[1].result=Done(0) /\ T.path[1]=Return
                      /\ T.path[2]=Upgrade /\ T.path[3]=Place(Big,0))
=============================================================================
