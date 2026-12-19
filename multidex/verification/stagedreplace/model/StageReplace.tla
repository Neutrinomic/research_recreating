-------------------------- MODULE StageReplace --------------------------
EXTENDS Integers, Sequences
IC == INSTANCE ICRules
I == INSTANCE ICIngress
K == INSTANCE ICInstall
C == INSTANCE ICClock
R == INSTANCE Rechain
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* D-06. Two waiting wallet limits, one proposal and a single book.
\* A new approval must name the exact still-waiting parent. Stage IDs
\* and public IDs are different spaces. An alias after release needs
\* a separate approval. Times are integer seconds within one epoch.
Owners == <<"venue","reserve","maker">>
Terms(w,p) == [owner |-> w, old |-> 20, key |-> 21, qty |-> 1, price |-> p,
                due |-> 16, side |-> 0, market |-> 1, epoch |-> 1]
Small == Terms(1,11)
Big == Terms(1,22)
Cost(b) == b.qty*b.price*1001
No(c) == [code |-> c, cancelled |-> FALSE, parked |-> FALSE]
Done(c) == [code |-> c, cancelled |-> TRUE, parked |-> c=0]
Row(b,v,r) == [terms |-> b, rule |-> v, result |-> r]
Blank == Row(Small,0,No(8))
Initial ==
    [venue |-> [parent |-> "waiting", child |-> "none", peer |-> "waiting",
        privateId |-> 0, entered |-> 0, saved |-> Blank, public |-> <<>>,
        free |-> 4990, held |-> 10010, locked |-> 501, peerHeld |-> 9009, peerFree |-> 100,
        pool |-> 15000, otherPool |-> 9000, fees |-> 17],
      reserve |-> 7, maker |-> 0, ledgers |-> <<1,2,3,4,5>>]
D == s.chain.memory.venue
Rights(d) == (IF d.pool>0 THEN 1 ELSE 0)+(IF d.otherPool>0 THEN 1 ELSE 0)
\* Prior unrelated staged limits and protected payments remain untouched.
Debt(status) == IF status="waiting" THEN 2 ELSE IF status="resting" THEN 1 ELSE 0
Owed(d) == 669 + 126*2 + Debt(d.parent)+Debt(d.child)+Debt(d.peer)+Rights(d)
Fresh(a,t) ==
    /\ a.mark>t \/ (Fault = "equal" /\ a.mark=t)
               \/ (Fault = "arrival" /\ a.mark>0 /\ a.now>t)
    /\ a.mark<=a.now /\ (a.epoch=1 \/ Fault = "epoch")
\* A strictly later active dispatch blocks a waiting cancellation.
Sealed(a,t) == (a.now<t+3 /\ Fault # "early") \/
       ((a.flight>t \/ (Fault = "equalFlight" /\ a.flight=t)) /\ a.now<t+15 /\ Fault # "flight")
Refund(d) ==
    [d EXCEPT !.parent="cancelled", !.held=0, !.free=@+d.held]
Propose(d,a) ==
    LET b == a.terms
        flat == Refund(d)
        amount == IF Fault = "fee" THEN b.price*1000 ELSE Cost(b)
        code == IF a.now>=b.due THEN 12 ELSE IF amount>flat.free THEN 6 ELSE 0
        q == IF code=0 THEN amount ELSE 0
        row == Row(b,a.rule,Done(code))
        changed == [flat EXCEPT !.free=@-q, !.held=q,
             !.child=IF code=0 THEN "waiting" ELSE "none",
             !.privateId=IF code#0 THEN 0 ELSE IF Fault = "rank" THEN 1 ELSE 3,
             !.entered=IF code#0 THEN 0 ELSE IF Fault = "age" THEN 1 ELSE a.now,
             !.saved=IF Fault = "forget" /\ code#0 THEN Blank ELSE row,
             !.locked=IF Fault = "lock" THEN 0 ELSE @,
             !.peerHeld=IF Fault = "peer" THEN 0 ELSE @,
             !.public=IF Fault = "immediate" THEN <<3>> ELSE @]
    IN CASE b.owner#1 /\ Fault # "owner" -> R!Refuse(No(8))
         [] d.saved#Blank ->
            IF b#d.saved.terms /\ Fault # "terms" THEN R!Refuse(No(10))
            ELSE IF Fault = "again" /\ d.saved.result.code=6 /\ d.free>=amount
                 THEN R!Accept(changed)
            ELSE IF Fault = "retag" /\ a.rule#d.saved.rule THEN R!Refuse(No(13))
                 ELSE R!Refuse(d.saved.result)
         [] d.parent#"waiting" /\ Fault # "alias" -> R!Refuse(No(13))
         [] a.now>=16 /\ Fault # "parentDue" -> R!Refuse(No(13))
         [] Sealed(a,1) -> R!Refuse(No(14))
         [] Fresh(a,1) /\ Fault # "busy" -> R!Refuse(No(7))
         [] code#0 /\ Fault = "reject" -> R!Refuse(No(code))
         [] OTHER -> R!Accept(changed)

Cancel(d,a) ==
    LET child == a.op="withdrawChild"
        t == IF child THEN d.entered ELSE 1
    IN CASE ~child /\ d.parent="cancelled" -> R!Refuse(No(0))
       [] (IF child THEN d.child ELSE d.parent)#"waiting" -> R!Refuse(No(13))
       [] Sealed(a,t) -> R!Refuse(No(14))
       [] child -> R!Accept([d EXCEPT !.child="cancelled", !.free=@+d.held, !.held=0])
       [] OTHER -> R!Accept(Refund(d))

\* One driver turn selects the lowest eligible acceptance number.
\* With no crossing offers, released limits rest at their original cap.
Serve(d,a) ==
    LET old == d.parent="waiting" /\ Fresh(a,1)
        peer == d.peer="waiting" /\ Fresh(a,2)
        new == d.child="waiting" /\ Fresh(a,d.entered)
    IN CASE a.now>=16 /\ d.child="waiting" /\ Fault # "cutoff" ->
                 R!Accept([d EXCEPT !.child="expired",!.free=@+d.held,!.held=0])
         [] old -> R!Accept([d EXCEPT !.parent="resting",!.public=Append(@,1)])
         [] peer /\ ~(new /\ Fault = "jump") ->
                 R!Accept([d EXCEPT !.peer="resting",!.public=Append(@,2)])
         [] new -> R!Accept([d EXCEPT !.child="resting",!.public=Append(@,d.privateId)])
         [] OTHER -> R!Refuse(No(0))

Reduce(owner,d,a) ==
    CASE owner="reserve" -> R!Accept(d)
      [] owner="maker" -> IF a.mode="late" THEN R!Refuse(No(12))
          ELSE R!Accept(IF a.op="replace" THEN a.now ELSE d)
      [] a.op="replace" -> Propose(d,a)
      [] a.op="serve" -> Serve(d,a)
      [] a.op="return" -> R!Accept([d EXCEPT !.free=@+d.pool,!.pool=0])
      [] a.op="other" -> R!Accept([d EXCEPT !.peerFree=@+d.otherPool,!.otherPool=0])
      [] OTHER -> Cancel(d,a)

Dispatch(c,a) ==
    LET left == s.test.left-Len(c.history)
        protected == 1024+Rights(c.memory.venue)
        admitted == IF a.op="replace" THEN left>protected \/ Fault = "tail"
                    ELSE left>0 /\ ~(Fault = "exit" /\ a.op="other" /\ left<=1026 /\ c.memory.venue.saved#Blank)
        r == R!Dispatch(c,Owners,a,Reduce,admitted,a.mode="store" /\ Fault # "store")
        trap == a.mode="trap"
        after == IC!Commit(c,r.state,~trap \/ Fault = "trap",a.mode#"budget" \/ Fault = "budget")
        code == CASE a.mode \in {"store","trap","budget"} -> No(99)
                  [] r.kind="busy" -> No(7)
                  [] r.kind="refusal" -> r.reason
                  [] a.op="replace" -> after.memory.venue.saved.result
                  [] OTHER -> No(0)
        e == I!Start(I!Receive(I!Entry(100),a.now),a.now)
        sent == I!Respond(e,a.now,IF code=No(99) THEN "rejected" ELSE "replied",code)
        gone == I!Forget(sent)
    IN [chain |-> after, reply |-> code, ok |-> R!Frame(c,Owners,a,r) /\
         sent.payload=code /\ gone.status="done" /\ I!Prune(gone,101).status="absent"]

\* Independent event contract. Each schedule fixes exact return values
\* and whether a record is appended, including missing-reply retries.
E(op,t,b,mark,flight,epoch,mode,answer,write) ==
    [op |-> op,t |-> t,b |-> b,mark |-> mark,flight |-> flight,epoch |-> epoch,
     mode |-> mode,answer |-> answer,write |-> write]
Place(t,b) == E("replace",t,b,0,0,1,"ok",Done(IF b=Big THEN 6 ELSE 0),TRUE)
Retry(t,b) == [Place(t,b) EXCEPT !.write=FALSE]
Stop(t,b,c) == [Retry(t,b) EXCEPT !.answer=No(c)]
Abort(mode,c) == [Stop(4,Small,c) EXCEPT !.mode=mode]
Turn(k,t,c) == E(k,t,Small,0,0,1,"ok",No(c),c=0)
\* Idling reports success without appending. A stale input here is a
\* sampled observation, not an actual change of the active price epoch.
Service(t,m,active) == [Turn("serve",t,0) EXCEPT !.mark=m, !.write=active]
Expired == [Small EXCEPT !.due=4]
Deadline == [Place(4,Expired) EXCEPT !.answer=Done(12)]
KeepOk == Turn("keep",4,0)
Buy == Place(4,Small)
Busy == [Stop(4,Small,7) EXCEPT !.mark=3]
Flight == [Stop(4,Small,14) EXCEPT !.flight=3]
CaseOf(k,path) == [id |-> k,path |-> path,left |-> IF k="tail" THEN 1026 ELSE 1027]
Tests == {
  CaseOf("deadline",<<Deadline,KeepOk,[Deadline EXCEPT !.write=FALSE],Stop(4,Small,10)>>),
  CaseOf("parentDue",<<Stop(16,Small,13)>>),
  CaseOf("queue",<<Buy,KeepOk,Service(6,5,TRUE),Service(6,5,TRUE),Retry(7,Small)>>),
  CaseOf("old",<<Service(4,3,TRUE),Stop(4,Small,13),KeepOk>>),
  CaseOf("cancel",<<Turn("cancel",4,0),Stop(4,Small,13)>>),
  CaseOf("won",<<Buy,[Turn("cancel",4,0) EXCEPT !.write=FALSE],Retry(5,Small)>>),
  CaseOf("barrier",<<Busy,Turn("cancel",4,0),Stop(4,Small,13)>>),
  CaseOf("flight",<<Flight,Buy,Turn("withdrawChild",6,14),Turn("withdrawChild",7,0)>>),
  CaseOf("early",<<Stop(3,Small,14),[Buy EXCEPT !.flight=1],Turn("withdrawChild",7,0)>>),
  CaseOf("fresh",<<Buy,Service(5,3,TRUE),Service(6,3,FALSE),Service(6,4,FALSE),
      [Service(6,5,FALSE) EXCEPT !.epoch=2],Service(7,6,TRUE)>>),
  CaseOf("expiry",<<Buy,Service(5,3,TRUE),Service(16,15,TRUE),Retry(17,Small)>>),
  CaseOf("funds",<<Place(4,Big),KeepOk,Turn("return",5,0),Retry(6,Big),Stop(6,Small,10)>>),
  CaseOf("conflict",<<Buy,Stop(4,Big,10)>>),
  CaseOf("owner",<<Stop(4,Terms(2,11),8),Buy>>),
  CaseOf("tail",<<Stop(4,Small,7),Turn("cancel",4,0),Turn("return",5,0),Turn("other",6,0)>>),
  CaseOf("store",<<Abort("store",99),KeepOk,Buy>>),
  CaseOf("trap",<<Abort("trap",99),Buy,Retry(5,Small)>>),
  CaseOf("budget",<<Abort("budget",99),Buy>>),
  CaseOf("maker",<<Abort("late",12),Buy>>),
  CaseOf("rollback",<<Buy,Turn("reject",4,0),Retry(5,Small)>>)}
Init ==
    \E test \in Tests : s=[test |-> test,pc |-> 1,chain |-> R!Start(Initial),
             clock |-> C!Start({"venue"},1),version |-> 1,ok |-> TRUE]
More == s.pc<=Len(s.test.path)
Move == s.test.path[s.pc]
Advance == [s EXCEPT !.pc=@+1]

\* Oracle is the expected final image from the schedule and value rules,
\* separate from the reducer's admission and execution branches.
Expected(d,a) ==
    LET q == a.terms.qty*a.terms.price*1001
        good == Move.answer=Done(0)
    IN CASE a.op="replace" -> [d EXCEPT !.parent="cancelled",
           !.child=IF good THEN "waiting" ELSE "none",
           !.saved=Row(a.terms,s.version,Move.answer),
           !.entered=IF good THEN a.now ELSE 0, !.privateId=IF good THEN 3 ELSE 0,
           !.free=@+10010-(IF good THEN q ELSE 0), !.held=IF good THEN q ELSE 0]
       [] a.op="cancel" -> [d EXCEPT !.parent="cancelled",!.free=15000,!.held=0]
       [] a.op="withdrawChild" -> [d EXCEPT !.child="cancelled",!.free=15000,!.held=0]
       [] a.op="return" -> [d EXCEPT !.pool=0,!.free=@+15000]
       [] a.op="other" -> [d EXCEPT !.otherPool=0,!.peerFree=9100]
       [] a.now=16 -> [d EXCEPT !.child="expired",!.free=15000,!.held=0]
       [] d.parent="waiting" -> [d EXCEPT !.parent="resting",!.public= <<1>>]
       [] d.peer="waiting" -> [d EXCEPT !.peer="resting",!.public= <<2>>]
       [] OTHER -> [d EXCEPT !.child="resting",!.public= <<2,3>>]

Apply ==
    LET clock == IF Move.t=C!Now(s.clock,"venue") THEN s.clock
                 ELSE C!Advance(s.clock,"venue",Move.t)
        a == [op |-> Move.op, now |-> C!Now(clock,"venue"), terms |-> Move.b,
              mark |-> Move.mark, flight |-> Move.flight, epoch |-> Move.epoch,
              mode |-> Move.mode,rule |-> s.version]
        x == Dispatch(s.chain,a)
        expect == IF Move.write THEN [s.chain EXCEPT !.history=Append(@,a),
                   !.memory.venue=Expected(D,a),
                   !.memory.maker=IF a.op="replace" THEN a.now ELSE @] ELSE s.chain
    IN s'=[Advance EXCEPT !.chain=x.chain, !.clock=clock,
             !.ok=@ /\ x.ok /\ x.reply=Move.answer /\ x.chain=expect]
Request == More /\ Move.op="replace" /\ Apply
ServiceStep == More /\ Move.op="serve" /\ Apply
CancelStep == More /\ Move.op \in {"cancel","withdrawChild"} /\ Apply
PoolStep == More /\ Move.op \in {"return","other"} /\ Apply

ImageCode(v) == K!Code(v,"private",1,2,0,0)
Image == [K!Empty("exchange",0) EXCEPT !.installed=TRUE, !.code=ImageCode(s.version),
            !.version=1+s.version, !.pages=1, !.heap=s.chain]
Post(x) ==
    LET changed == IF Fault = "drop" THEN [x EXCEPT !.heap.memory.venue.saved=Blank]
                   ELSE x
    IN K!Hook(changed,Move.op="keep" \/ Fault = "post")
Fits(x) == x.pages=1
Keep ==
    /\ More /\ Move.op \in {"keep","reject"}
    /\ LET target == [id |-> "exchange",policy |-> [controllers |-> {"controller"}]]
           result == K!Apply(Image,target,"controller",K!Request("upgrade","keep",FALSE),
                 ImageCode(s.version+1),"Spec",K!Pass,K!Pass,K!Pass,Post,Fits)
           ok == Move.op="keep"
           expected == IF ok THEN [Image EXCEPT !.version=@+1, !.code=ImageCode(s.version+1)] ELSE Image
       IN s'=[Advance EXCEPT !.chain=result.image.heap, !.version=result.image.code.id,
                !.ok=@ /\ result.image=expected /\ result.outcome=(IF ok THEN "ok" ELSE "post")]
Next == Request \/ ServiceStep \/ CancelStep \/ PoolStep \/ Keep \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Recheck pool returns at every prefix in both orders. These operations
\* have different keys from either stage and are separately authorized.
Return(c,k) ==
    LET a == [op |-> k,mode |-> "ok",now |-> C!Now(s.clock,"venue")]
        d == c.memory.venue
        due == IF k="return" THEN d.pool ELSE d.otherPool
        expected == IF k="return" THEN [d EXCEPT !.pool=0,!.free=@+due]
                    ELSE [d EXCEPT !.otherPool=0,!.peerFree=@+due]
        x == Dispatch(c,a)
    IN IF due=0 THEN [chain |-> c,ok |-> TRUE]
       ELSE [chain |-> x.chain,ok |-> x.ok /\ x.reply=No(0)
           /\ x.chain=[c EXCEPT !.memory.venue=expected,!.history=Append(@,a)]]
Exits(x,y) ==
    LET one == Return(s.chain,x)
        two == Return(one.chain,y)
    IN one.ok /\ two.ok /\ s.test.left-Len(two.chain.history)>=Owed(two.chain.memory.venue)
StageReplaceSafety ==
    /\ s.ok /\ R!Replays(Initial,Owners,Reduce,s.chain)
    /\ D.free+D.held+D.pool=30000 /\ D.free>=0 /\ D.locked=501
    /\ D.peerFree+D.otherPool=9100 /\ D.peerHeld=9009 /\ D.fees=17
    /\ D.held=(IF D.parent \in {"waiting","resting"} THEN 10010
               ELSE IF D.child \in {"waiting","resting"} THEN 11011 ELSE 0)
    /\ (D.saved#Blank => D.parent="cancelled")
    /\ (D.child#"none" => D.saved.result=Done(0) /\ D.privateId=3 /\ D.entered=4)
    /\ (D.child="resting" => D.public= <<2,3>>)
    /\ s.test.left-Len(s.chain.history)>=Owed(D)
    /\ Exits("return","other") /\ Exits("other","return")
Finished(k) == s.test.id=k /\ ~More
NeverDeadline == ~Finished("deadline")
NeverParentDue == ~Finished("parentDue")
NeverQueue == ~Finished("queue")
NeverReleased == ~Finished("old")
NeverCancel == ~Finished("cancel")
NeverWon == ~Finished("won")
NeverBarrier == ~Finished("barrier")
NeverFlight == ~Finished("flight")
NeverEarly == ~Finished("early")
NeverFresh == ~Finished("fresh")
NeverExpiry == ~Finished("expiry")
NeverFunds == ~Finished("funds")
NeverConflict == ~Finished("conflict")
NeverOwner == ~Finished("owner")
NeverTail == ~Finished("tail")
NeverStore == ~Finished("store")
NeverTrap == ~Finished("trap")
NeverBudget == ~Finished("budget")
NeverMaker == ~Finished("maker")
NeverRollback == ~Finished("rollback")
=============================================================================
