------------------------ MODULE GuardActivation ------------------------
EXTENDS Naturals, Sequences
IC == INSTANCE ICRules
I == INSTANCE ICIngress
K == INSTANCE ICInstall
M == INSTANCE ICManagement
C == INSTANCE ICClock
R == INSTANCE Rechain

CONSTANT Fault
VARIABLE s
Target == M!Target("exchange", "local", M!Policy({"controller"}, {}, {}, FALSE), 100)
Owners == <<"venue">>
Off == [revision |-> 0, conversion |-> 0]
Legacy == [rule |-> 1, conversion |-> 0, epoch |-> 0, round |-> 0, mark |-> 0, touch |-> 0]
Empty == [terms |-> Legacy, result |-> "empty", revision |-> 0]
Genesis == [venue |-> [guard |-> Off, old |-> Empty, next |-> Empty, parent |-> TRUE, revision |-> 0]]
Code(v) == K!Code(v, "private", 1, 2, R!Start(Genesis), 0)
History == s.image.heap
D == History.memory.venue
Active == D.guard.revision # 0
Upgraded == s.image.code.id = 14

\* The local price owner supplies four already authenticated readings.
\* A zero observation represents no publication. Time may stand still.
Board(t,e,r,m,b,observed) == [time |-> t,epoch |-> e,round |-> r,mark |-> m,
    touch |-> b,observed |-> observed]
Boards ==
    <<Board(200,1,7,1001,0,<<20,20,20,0>>),
      Board(200,1,7,1001,0,<<20,20,20,19>>),
      Board(200,1,7,1001,0,<<20,20,20,20>>),
      Board(201,1,7,1001,0,<<20,20,20,20>>),
      Board(201,2,0,0,0,<<0,0,0,0>>),
      Board(202,2,1,999,1000,<<202,202,202,202>>)>>
B == Boards[s.phase]
Now == C!Now(s.clock,Target.id)
Fresh(i) == B.observed[i] > 0 /\ Now <= B.observed[i]+180
Review == [rule |-> 2,conversion |-> 1,epoch |-> B.epoch,round |-> B.round,
           mark |-> B.mark,touch |-> B.touch]
\* Fixed eligible parent and successor limit 1052. With no opposite it
\* rests. Crossing an ask of 1000 against mark 999 refuses placement.
Outcome(t) == IF t.rule=2 /\ t.touch>0 /\ 1052>t.mark+t.mark \div 20
              THEN "cancelled" ELSE "placed"
Command(k,t) == [op |-> "replace",key |-> k,terms |-> t]
Enable(e) == [op |-> "activate",epoch |-> e]
Receipt(a,n) == [terms |-> a.terms,result |-> Outcome(a.terms),revision |-> n]
First == Command("old",Legacy)

\* Rechain consumes only recorded inputs. Live authority and freshness
\* are checked before dispatch. Duplicate refusals never append history.
Reduce(owner,d,a) ==
    LET n == d.revision+1
        on == d.guard.revision#0
    IN IF a.op="activate" THEN
          IF on /\ Fault # "twice" THEN R!Refuse("active")
          ELSE R!Accept([d EXCEPT !.revision=n,!.guard=[revision |-> n,conversion |-> 1]])
       ELSE LET saved == d[a.key] IN
          IF saved#Empty THEN
             IF saved.terms=a.terms \/ Fault = "conflict" THEN R!Refuse("replay")
             ELSE R!Refuse("conflict")
          ELSE IF ~on /\ a.terms.rule=2 /\ Fault # "early" THEN R!Refuse("review")
          ELSE IF on /\ a.terms.rule=1 /\ Fault # "downgrade" THEN R!Refuse("review")
          ELSE R!Accept([d EXCEPT !.revision=n,![a.key]=Receipt(a,n),
                         !.parent=IF a.key="next" THEN FALSE ELSE @])
Fits(image) == TRUE
Pass(image) == K!Pass(image)
Init ==
    LET base == K!Apply(K!Empty(Target.id,0),Target,"controller",
                         K!Request("install","omitted",FALSE),Code(13),"Spec",
                         Pass,Pass,Pass,Pass,Fits)
        seed == R!Dispatch(base.image.heap,Owners,First,Reduce,TRUE,FALSE)
    IN /\ base.outcome="ok" /\ seed.kind="commit"
       /\ s=[image |-> [base.image EXCEPT !.heap=seed.state],phase |-> 1,
             clock |-> C!Start({Target.id},200),ok |-> TRUE,event |-> "seeded"]

\* Upgrade the pre-populated v13 once and KEEP the v14 projection once.
\* The trapping post writes a provisional empty state before failing.
Upgrade(trap) ==
    LET post(image) ==
            LET changed == IF trap THEN R!Start(Genesis)
                           ELSE IF Fault = "legacy" THEN [image.heap EXCEPT !.memory.venue.old=Empty]
                           ELSE IF Fault = "keep" THEN [image.heap EXCEPT !.memory.venue.guard=Off]
                           ELSE image.heap
            IN K!Hook([image EXCEPT !.heap=changed],~trap)
        result == K!Apply(s.image,Target,"controller",K!Request("upgrade","keep",FALSE),
                          Code(14),"Spec",Pass,Pass,Pass,post,Fits)
        expected == IF trap THEN result.outcome="post" /\ result.image=s.image
                    ELSE result.outcome="ok" /\ result.image.heap=History
                         /\ result.image.version=s.image.version+1 /\ result.image.code.id=14
    IN /\ s.image.version < 3
       /\ s'=[s EXCEPT !.image=result.image,!.ok=@ /\ expected,
              !.event=IF trap THEN "postTrap" ELSE "keep"]
Advance ==
    /\ Upgraded /\ s.phase<Len(Boards)
    /\ LET t == Boards[s.phase+1].time
           altered == IF Fault = "rotation" /\ s.phase=4
                      THEN [s.image EXCEPT !.heap.memory.venue.guard=Off] ELSE s.image
       IN s'=[s EXCEPT !.phase=@+1,!.clock=IF t=Now THEN @ ELSE C!Advance(@,Target.id,t),
             !.image=altered,!.ok=@ /\ altered=s.image,!.event="advance"]

\* An activation requires all four current markets. A replacement needs
\* its own fresh market. A replay precedes all current publisher checks.
Gate(a,caller) ==
    IF a.op="activate" THEN
      IF caller \notin Target.policy.controllers /\ Fault # "authority" THEN "denied"
      ELSE IF Active THEN "dispatch"
      ELSE IF a.epoch#B.epoch /\ Fault # "epoch" THEN "unavailable"
      ELSE IF \A i \in 1..4 : Fresh(i) \/ (Fault = "three" /\ i=4)
                                  \/ (Fault = "stale" /\ B.observed[i]>0)
           THEN "dispatch" ELSE "unavailable"
    ELSE IF D[a.key]#Empty /\ Fault # "recheck" THEN "dispatch"
    ELSE IF a.terms.rule=1 THEN IF Active /\ Fault = "recheck" THEN "review" ELSE "dispatch"
    ELSE IF ~Fresh(1) /\ Fault # "unpriced" THEN "unavailable"
    ELSE IF a.terms#Review /\ Fault # "terms" THEN "review" ELSE "dispatch"
Reply(code) == [status |-> code,receipt |-> Empty]
Saved(row) == [status |-> "receipt",receipt |-> row]
Answer(a,gate,result) ==
    IF gate#"dispatch" THEN Reply(gate)
    ELSE IF result.kind="busy" THEN Reply("busy")
    ELSE IF result.kind="refusal" THEN
       IF result.reason="replay" THEN Saved(D[a.key]) ELSE Reply(result.reason)
    ELSE IF a.op="activate" THEN Reply("active") ELSE Saved(result.state.memory.venue[a.key])

\* Comparison against independent effects for each turn. The monitor
\* checks both returned values and the exact durable image, including
\* the action log, on successful calls and on business refusals.
Expected(a,decision) ==
    LET n == D.revision+1
    IN IF decision="activate" THEN
          [History EXCEPT !.memory.venue.guard=[revision |-> n,conversion |-> 1],
            !.memory.venue.revision=n,!.history=Append(@,a)]
       ELSE IF decision \in {"placed","cancelled"} THEN
          [History EXCEPT !.memory.venue.next=[terms |-> a.terms,result |-> decision,revision |-> n],
            !.memory.venue.revision=n,!.memory.venue.parent=FALSE,!.history=Append(@,a)]
       ELSE History
Turn(a,caller,mode,decision,event) ==
    LET trap == mode="trap"
        turn == I!Start(I!Receive(I!Entry(250),Now),Now)
        gate == Gate(a,caller)
        result == IF gate="dispatch" THEN R!Dispatch(History,Owners,a,Reduce,mode#"busy",FALSE)
                  ELSE [kind |-> "refusal",reason |-> gate,state |-> History]
        after == IC!Commit(History,result.state,~trap \/ Fault = "trap",TRUE)
        body == IF trap THEN Reply("trap") ELSE Answer(a,gate,result)
        response == I!Respond(turn,Now,IF trap THEN "rejected" ELSE "replied",body)
        expected == Expected(a,decision)
        wanted == CASE decision="activate" -> Reply("active")
                    [] decision="replay" -> Saved(D[a.key])
                    [] decision \in {"placed","cancelled"} -> Saved(expected.memory.venue.next)
                    [] OTHER -> Reply(decision)
    IN /\ Upgraded
       /\ s'=[s EXCEPT !.image.heap=after,!.event=event,
                !.ok=@ /\ after=expected /\ response.payload=wanted
                      /\ R!Frame(History,Owners,a,result) /\ I!Forget(response).status="done"]
Activate ==
    \/ /\ ~Active
       /\ \/ /\ s.phase \in {3,6}
             /\ \/ Turn(Enable(B.epoch),"controller","live","activate","on")
                \/ Turn(Enable(B.epoch),"controller","trap","trap","rolledBack")
                \/ Turn(Enable(B.epoch),"controller","busy","busy","full")
                \/ Turn(Enable(B.epoch),"customer","live","denied","denied")
                \/ Turn(Enable(3-B.epoch),"controller","live","unavailable","wrongEpoch")
          \/ /\ s.phase \notin {3,6}
             /\ Turn(Enable(B.epoch),"controller","live","unavailable","missing")
    \/ /\ Active
       /\ \/ Turn(Enable(B.epoch),"controller","live","active","repeat")
          \/ Turn(Enable(B.epoch),"customer","live","denied","denied")
Replace ==
    /\ D.parent
    /\ \/ Turn(Command("next",Legacy),"customer","live",
               IF Active THEN "review" ELSE "placed",IF Active THEN "blocked" ELSE "legacy")
       \/ /\ ~Active /\ s.phase \in {3,6}
          /\ Turn(Command("next",Review),"customer","live","review","early")
       \/ /\ Active
          /\ \/ /\ s.phase \in {3,6}
                /\ \/ Turn(Command("next",Review),"customer","live",
                           IF s.phase=3 THEN "placed" ELSE "cancelled","guarded")
                   \/ Turn(Command("next",[Review EXCEPT !.touch=@+1]),"customer","live","review","requote")
             \/ /\ s.phase \in {4,5}
                /\ Turn(Command("next",[Review EXCEPT !.epoch=1,!.round=7,!.mark=1001]),
                        "customer","live","unavailable","stopped")
Replay ==
    /\ Active
    /\ \/ Turn(First,"customer","live","replay","oldReplay")
       \/ /\ ~D.parent
          /\ \/ Turn(Command("next",D.next.terms),"customer","live","replay","same")
             \/ Turn(Command("next",IF D.next.terms=Legacy THEN Review ELSE Legacy),
                        "customer","live","conflict","conflict")
             \/ /\ D.next.terms.rule=2
                /\ Turn(Command("next",[D.next.terms EXCEPT !.round=@+1]),
                        "customer","live","conflict","changed")
Next == Upgrade(FALSE) \/ Upgrade(TRUE) \/ Advance \/ Activate \/ Replace \/ Replay \/ UNCHANGED s
Spec == Init /\ [][Next]_s
GuardActivationSafety ==
    /\ s.ok /\ Now=B.time /\ R!Replays(Genesis,Owners,Reduce,History)
    /\ D.old=[terms |-> Legacy,result |-> "placed",revision |-> 1]
    /\ (D.parent <=> D.next=Empty)
    /\ (D.guard.conversion=1 <=> Active)
    /\ Len(History.history)=D.revision /\ D.revision<=3
    /\ (Active => History.history[D.guard.revision].op="activate")
    /\ (~D.parent => (D.next.terms.rule=2 <=> Active /\ D.next.revision>D.guard.revision))
NeverLegacy == ~(s.event="same" /\ D.next.terms.rule=1 /\ s.phase=5)
NeverOld == ~(s.event="oldReplay" /\ s.phase=5 /\ s.image.version=3)
NeverAccepted == ~(s.event="same" /\ s.phase=6 /\ D.next.terms.rule=2 /\ D.next.result="placed")
NeverCancelled == ~(s.event="same" /\ D.next.result="cancelled"
                    /\ History.history[D.guard.revision].epoch=1)
NeverRotation == ~(s.event="stopped" /\ s.phase=5 /\ Active)
NeverAge == ~(s.event="stopped" /\ s.phase=4 /\ Active)
NeverBlocked == ~(s.event="blocked" /\ s.phase=5)
NeverEarly == ~(s.event="early" /\ ~Active)
NeverChanged == ~(s.event="changed" /\ s.phase=5)
NeverConflict == ~(s.event="conflict" /\ D.next.terms.rule=2)
NeverRequote == ~(s.event="requote" /\ D.parent)
NeverTrap == ~(s.event="rolledBack" /\ ~Active)
NeverFull == ~(s.event="full" /\ ~Active)
NeverDenied == ~(s.event="denied")
NeverThree == ~(s.event="missing" /\ s.phase=1)
NeverStale == ~(s.event="missing" /\ s.phase=2)
NeverEpoch == ~(s.event="wrongEpoch")
NeverAgain == ~(s.event="repeat" /\ s.phase=5)
NeverKeep == ~(s.event="keep" /\ Active /\ D.next.terms.rule=2)
NeverPostTrap == ~(s.event="postTrap" /\ Active /\ D.next.terms.rule=2)
=============================================================================
