------------------------------ MODULE Freeze ------------------------------
EXTENDS Integers, Sequences
L == INSTANCE ICRCLedger
R == INSTANCE Rechain
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES scenario, step, journal, ledgers, read, last, correct
vars == <<scenario, step, journal, ledgers, read, last, correct>>

\* Each lane is a different fee-burning ICRC ledger and reserve account.
Assets == {1,2}
X == L!Account("venue", L!None)
U == L!Account("owner", L!None)
D == L!Account("donor", L!None)
Policy == L!Policy(1, 10, 0, FALSE)
Start(n) == L!Start([k \in {L!Key(X), L!Key(U), L!Key(D)} |->
                       IF k = L!Key(X) THEN n ELSE IF k = L!Key(D) THEN 101 ELSE 0])
Pay(l) == L!Apply(l, Policy, 0, X.owner, L!Transfer(X.sub, U, 20, 1, 4, 0))
TopUp(l, n) == L!Apply(l, Policy, 0, D.owner, L!Transfer(D.sub, X, n, 1, 5, 0)).state
Actual(i) == ledgers[i].balances[L!Key(X)]
Paid(i) == ledgers[i].balances[L!Key(U)] = 20

\* Directed schedules bound the number of interleavings. A set of commands
\* gives TLC a choice of turns at that position. Each read spans two turns.
CaseOf(a,b,block,commands) == [opening |-> <<a,b>>, block |-> block, plan |-> commands]
One(kind,i) == {<<kind,i>>}
F(i) == <<One("audit",i), One("reply",i)>>
C(i) == <<One("clear",i), One("reply",i)>>
P(i) == <<One("prepare",i), One("send",i)>>
Try(i) == {<<"prepare",i>>, <<"send",i>>, <<"resume",i>>}
Finish == {<<"reply",1>>, <<"revoked",1>>, <<"mismatch",1>>}
Interleave == {<<"prepare",2>>, <<"pause",1>>, <<"idle",1>>}
Funding == {<<"fund",1>>,<<"surplus",1>>,<<"idle",1>>}
Plans ==
    [manual |-> CaseOf(100,100,"none",
        <<One("pause",1)>> \o P(1) \o <<One("replyPay",1), One("resume",1)>>),
     already |-> CaseOf(99,100,"none",
        <<One("pause",1)>> \o F(1) \o <<Try(1)>> \o P(2) \o <<One("replyPay",2)>>),
     prepared |-> CaseOf(99,100,"none",
        <<One("prepare",1)>> \o F(1) \o <<One("send",1), One("cancel",1), One("resume",1)>>),
     primary |-> CaseOf(20,100,"none",
        P(1) \o <<One("replyPay",1), One("prepare",1), One("resume",1)>>),
     retry |-> CaseOf(20,100,"none",
        P(1) \o <<One("lose",1), One("send",1), One("replyPay",1), One("send",1),
                  One("fund",1)>> \o C(1)),
     unknown |-> CaseOf(20,100,"none",
        P(1) \o <<One("lose",1)>> \o F(1) \o <<One("send",1), One("fund",1)>> \o C(1)),
     recover |-> CaseOf(99,100,"none",
        P(1) \o <<One("lose",1)>> \o F(1) \o <<One("resolve",1), One("fund",1)>>
        \o C(1) \o <<One("resume",1)>>),
     equalFloor |-> CaseOf(79,100,"none", P(1) \o F(1)),
     shortFloor |-> CaseOf(78,100,"none", P(1) \o F(1) \o <<One("replyPay",1)>>),
     two |-> CaseOf(99,99,"none",
        F(1) \o F(2) \o <<One("fund",1)>> \o C(1) \o <<One("resume",1), One("fund",2)>>
        \o C(2) \o <<One("resume",1)>>),
     clearRace |-> CaseOf(99,100,"none",
        F(1) \o <<Funding, One("clear",1),
                   Interleave, Finish, One("resume",1)>>),
     readRace |-> CaseOf(99,100,"none",
        <<One("audit",1), Interleave \cup One("prepare",1), Finish>>),
     push |-> CaseOf(99,100,"push", F(1) \o <<One("fund",1)>> \o C(1)),
     pull |-> CaseOf(99,100,"pull", F(1) \o <<One("fund",1)>> \o C(1)),
     stillPrepared |-> CaseOf(99,100,"none",
        <<One("prepare",1)>> \o F(1) \o <<One("fund",1)>> \o C(1) \o <<One("send",1)>>),
     otherExitDuringClear |-> CaseOf(99,100,"none",
        F(1) \o <<One("fund",1), One("clear",1), One("prepare",2), One("reply",1)>>),
     repeat |-> CaseOf(99,100,"none",
        F(1) \o <<One("fund",1)>> \o F(1) \o <<One("resume",1)>>),
     cross |-> CaseOf(99,100,"none",
        F(1) \o P(2) \o <<One("fund",1)>> \o C(1) \o <<One("replyPay",2)>>)]
Fixture == Plans[scenario]
Done == step > Len(Fixture.plan)
Input == Fixture.plan[step]

\* Status 0 unused, 1 prepared, 2 in flight, 3 uncertain, 4 settled,
\* 5 refused on the first attempt, 6 cancelled before dispatch.
Initial ==
    [venue |-> [paused |-> FALSE, frozen |-> <<FALSE,FALSE>>, rev |-> 0, movement |-> <<0,0>>,
       rows |-> [i \in Assets |->
          [status |-> 0, attempts |-> 0, free |-> 90, locked |-> 0,
           held |-> 8, fees |-> 2, block |-> IF i = 1 THEN Fixture.block ELSE "none"]]]]
Owners == <<"venue">>
V == journal.memory.venue
Row(i) == V.rows[i]
EmptyRead == [kind |-> "idle", asset |-> 0, rev |-> 0, stamp |-> 0, amount |-> 0]
Init ==
    /\ scenario \in DOMAIN Plans /\ step = 1
    /\ journal = R!Start(Initial)
    /\ ledgers = [i \in Assets |-> Start(Fixture.opening[i])]
    /\ read = EmptyRead /\ last = "start" /\ correct = TRUE

Total(t) == t.free + t.locked + t.held + t.fees
Unresolved(t) == t.status \in {2,3} \/ t.block = "pull"
Floor(t) == Total(t) - (IF t.status \in {2,3} THEN 20 + 1 ELSE 0)
Latch(d,i) == [d EXCEPT !.paused = TRUE, !.frozen[i] = TRUE]
Save(d) == R!Accept([d EXCEPT !.rev = @ + 1])
Reject == R!Refuse("blocked")
Change(d,i,t) == Save([d EXCEPT !.rows[i] = t])
Unlock(t,s) == [t EXCEPT !.status = s, !.free = @ + 21, !.locked = @ - 21]
Decide(d,a) ==
    LET i == a.asset
        t == d.rows[i]
        blocked == d.frozen[i]
        thaw == a.kind = "clear"
        current == (a.rev = d.rev \/ (thaw /\ Fault = "revision"))
                   /\ (a.controller \/ (thaw /\ Fault = "authority"))
                   /\ (a.peer = i \/ (thaw /\ Fault = "ledger"))
        sameAsset == CASE Fault = "skipMovement" -> TRUE
                       [] Fault = "allRevisions" -> a.started = d.rev
                       [] OTHER -> a.stamp = d.movement[i]
    IN CASE a.kind = "pause" -> IF d.paused THEN Reject ELSE Save([d EXCEPT !.paused = TRUE])
       [] a.kind = "resume" ->
            IF d.paused /\ (d.frozen = <<FALSE,FALSE>> \/ Fault = "resume")
            THEN Save([d EXCEPT !.paused = FALSE]) ELSE Reject
       [] a.kind = "audit" ->
            IF current /\ sameAsset /\ ~blocked /\ (~d.paused \/ Fault # "global")
              /\ a.amount < (IF Fault = "prepared" /\ t.status = 1 THEN Floor(t)-21 ELSE Floor(t))
            THEN Save(Latch(d,i)) ELSE Reject
       [] a.kind = "clear" ->
            IF blocked /\ current /\ (~Unresolved(t) \/ Fault = "unresolved")
              /\ (t.block # "push" \/ Fault = "push")
              /\ a.amount >= Total(t) - (IF Fault = "fees" THEN t.fees ELSE 0)
            THEN Save([d EXCEPT !.frozen = IF Fault = "both" THEN <<FALSE,FALSE>>
                                             ELSE [@ EXCEPT ![i] = FALSE],
                                  !.paused = Fault # "automatic"])
            ELSE Reject
       [] a.kind = "prepare" ->
            IF t.status = 0 /\ (~blocked \/ Fault = "prepare") /\ (Fault # "all" \/ ~d.paused)
            THEN Change(d,i,[t EXCEPT !.status = 1, !.free = @ - 21, !.locked = @ + 21])
            ELSE Reject
       [] a.kind = "send" ->
            IF t.status \in {1,3} /\ t.attempts < 2 /\
                 (~blocked \/ Fault = "send" \/ (t.status = 3 /\ Fault = "retry"))
            THEN Change(d,i,[t EXCEPT !.status = 2, !.attempts = @ + 1]) ELSE Reject
       [] a.kind = "cancel" ->
            IF t.status = 1 THEN Change(d,i,Unlock(t,6)) ELSE Reject
       [] a.kind = "deficit" ->
            LET next == IF Fault = "payout" THEN d ELSE Latch(d,i)
                result == IF t.attempts = 1 \/ Fault = "unlock" THEN Unlock(t,5)
                          ELSE [t EXCEPT !.status = 3]
            IN Change(next,i,result)
       [] a.kind = "unknown" -> Change(d,i,[t EXCEPT !.status = 3])
       [] a.kind = "post" ->
            Change(d,i,[t EXCEPT !.status = 4, !.locked = @ - 21])

\* Store the last local movement revision for the selected asset. In
\* the implementation this stamp only has to outlast the balance read.
Reduce(owner,d,a) ==
    LET r == Decide(d,a)
    IN IF r.ok /\ a.kind \notin {"pause","resume"}
       THEN [r EXCEPT !.value.movement[a.asset] = r.value.rev] ELSE r

\* Independent oracle using literal obligations in this fixture. A paying
\* ledger reply and a later proof of the same block both close one lock.
Allowed(a) ==
    LET i == a.asset
        status == Row(i).status
        ready == a.controller /\ a.rev = Len(journal.history) /\ a.peer = i
        quiet == \A n \in (a.started+1)..Len(journal.history) :
                   LET h == journal.history[n]
                   IN h.asset # i \/ h.kind \in {"pause","resume"}
        floor == IF status \in {2,3,4} THEN 79 ELSE 100
        total == IF status = 4 THEN 79 ELSE 100
    IN CASE a.kind = "pause" -> ~V.paused
       [] a.kind = "resume" -> V.paused /\ ~V.frozen[1] /\ ~V.frozen[2]
       [] a.kind = "prepare" -> ~V.frozen[i] /\ status = 0
       [] a.kind = "send" -> ~V.frozen[i] /\ status \in {1,3} /\ Row(i).attempts < 2
       [] a.kind = "cancel" -> status = 1
       [] a.kind = "audit" -> ready /\ quiet /\ ~V.frozen[i] /\ a.amount < floor
       [] a.kind = "clear" -> ready /\ V.frozen[i] /\ status \notin {2,3}
                              /\ Row(i).block = "none" /\ a.amount >= total
       [] a.kind \in {"deficit","unknown"} -> status = 2
       [] a.kind = "post" -> status \in {2,3}

Action(kind,i) == [kind |-> kind, asset |-> i, rev |-> V.rev, amount |-> 0,
                    stamp |-> V.movement[i], started |-> V.rev,
                    controller |-> TRUE, peer |-> i]
Commit(a) ==
    LET r == R!Dispatch(journal, Owners, a, Reduce, TRUE, FALSE)
        final == IC!Commit(journal,r.state,r.kind = "commit",TRUE)
    IN /\ journal' = IF Fault = "record" /\ a.kind = "audit" THEN [final EXCEPT !.history = journal.history] ELSE final
       /\ correct' = ((r.kind = "commit") = Allowed(a) /\ R!Frame(journal,Owners,a,r))
       /\ last' = CASE r.kind = "commit" -> a.kind
                      [] ~a.controller -> "revoked"
                      [] a.peer # a.asset -> "mismatch"
                      [] a.rev # V.rev -> "stale"
                      [] OTHER -> "blocked"

Begin(kind,i) ==
    /\ read.kind = "idle"
    /\ read' = [kind |-> kind, asset |-> i, rev |-> V.rev, stamp |-> V.movement[i], amount |-> Actual(i)]
    /\ last' = "waiting"
    /\ UNCHANGED <<journal, ledgers, correct>>
FinishRead(kind) ==
    /\ read.kind # "idle"
    /\ LET i == read.asset
           a == [Action(read.kind,i) EXCEPT
                       !.rev = IF read.kind = "audit" THEN V.rev ELSE read.rev,
                       !.started = read.rev, !.stamp = read.stamp, !.amount = read.amount,
                       !.controller = kind # "revoked",
                       !.peer = IF kind = "mismatch" THEN 3-i ELSE i]
       IN Commit(a)
    /\ read' = EmptyRead /\ UNCHANGED ledgers
Local(kind,i) ==
    /\ Commit(Action(kind,i))
    /\ UNCHANGED <<ledgers, read>>
Peer(kind,i) ==
    /\ Row(i).status = 2
    /\ LET r == Pay(ledgers[i])
           result == IF kind = "lose" THEN "unknown"
                     ELSE IF r.status = "InsufficientFunds" THEN "deficit" ELSE "post"
       IN /\ r.status \in {"Ok","Duplicate","InsufficientFunds"}
          /\ ledgers' = [ledgers EXCEPT ![i] = r.state]
          /\ Commit(Action(result,i))
    /\ UNCHANGED read
Recovery(i) ==
    /\ Paid(i) /\ Row(i).status = 3 /\ Commit(Action("post",i))
    /\ UNCHANGED <<ledgers, read>>
Fund(kind,i) ==
    /\ LET n == 100 - Fixture.opening[i] + (IF kind = "surplus" THEN 1 ELSE 0)
       IN ledgers' = [ledgers EXCEPT ![i] = TopUp(@,n)]
    /\ last' = kind /\ UNCHANGED <<journal, read, correct>>
Advance ==
    /\ UNCHANGED scenario
    /\ ~Done /\ step' = step + 1
    /\ \E command \in Input :
        LET kind == command[1]
            i == command[2]
        IN CASE kind \in {"clear","audit"} -> Begin(kind,i)
             [] kind \in {"reply","mismatch","revoked"} -> FinishRead(kind)
             [] kind \in {"replyPay","lose"} -> Peer(kind,i)
             [] kind = "resolve" -> Recovery(i)
             [] kind \in {"fund","surplus"} -> Fund(kind,i)
             [] kind = "idle" ->
                        UNCHANGED <<journal,ledgers,read,last,correct>>
             [] OTHER -> Local(kind,i)
Next == Advance \/ (Done /\ UNCHANGED vars)

\* Reconstruct only the controls from accepted actions, without consulting
\* the live bitset or copying the operational reducer for this projection.
RECURSIVE Projection(_)
Projection(n) ==
    IF n = 0 THEN [paused |-> FALSE, frozen |-> <<FALSE,FALSE>>]
    ELSE LET prev == Projection(n - 1)
             a == journal.history[n]
         IN CASE a.kind \in {"audit","deficit"} ->
                    [prev EXCEPT !.paused = TRUE, !.frozen[a.asset] = TRUE]
              [] a.kind = "clear" -> [prev EXCEPT !.frozen[a.asset] = FALSE]
              [] a.kind \in {"pause","resume"} -> [prev EXCEPT !.paused = a.kind = "pause"]
              [] OTHER -> prev
FreezeSafety ==
    /\ correct /\ V.rev = Len(journal.history)
    /\ [paused |-> V.paused, frozen |-> V.frozen] = Projection(V.rev)
    /\ (V.frozen[1] \/ V.frozen[2]) => V.paused
    /\ \A i \in Assets :
        LET t == Row(i)
        IN /\ t.locked = IF t.status \in {1,2,3} THEN 21 ELSE 0
           /\ t.free = IF t.status \in {1,2,3,4} THEN 69 ELSE 90
           /\ (t.status = 4 => Paid(i))
           /\ (t.status = 5 => t.attempts = 1 /\ ~Paid(i))
           /\ Total(t) = IF t.status = 4 THEN 79 ELSE 100
    /\ R!Replays(Initial, Owners, Reduce, journal)

NeverManual == ~(scenario = "manual" /\ Done /\ Row(1).status = 4 /\ ~V.paused)
NeverOther == ~(scenario = "already" /\ Done /\ V.frozen[1] /\ Row(2).status = 4)
NeverCancel == ~(scenario = "prepared" /\ Done /\ Row(1).status = 6 /\ V.frozen[1])
NeverPrimary == ~(scenario = "primary" /\ Done /\ Row(1).status = 5 /\ V.frozen[1])
NeverUnknown == ~(scenario = "unknown" /\ Done /\ Row(1).status = 3 /\ V.frozen[1])
NeverRetry == ~(scenario = "retry" /\ Done /\ Row(1).attempts = 2 /\ Row(1).status = 3 /\ V.frozen[1])
NeverRecovered == ~(scenario = "recover" /\ Done /\ Row(1).status = 4 /\ ~V.paused)
NeverBoth == ~(scenario = "two" /\ V.frozen = <<TRUE,TRUE>>)
NeverSeparate == ~(scenario = "two" /\ V.frozen = <<FALSE,TRUE>> /\ last = "blocked")
NeverResume == ~(scenario = "two" /\ Done /\ V.frozen = <<FALSE,FALSE>> /\ ~V.paused)
NeverPendingPush == ~(scenario = "push" /\ Done /\ V.frozen[1] /\ Actual(1) = 100)
NeverStale == ~(scenario = "otherExitDuringClear" /\ Done /\ last = "stale" /\ V.frozen[1])
NeverExactFloor == ~(scenario = "equalFloor" /\ Done /\ ~V.frozen[1] /\ ~V.paused)
NeverPendingPaid == ~(scenario = "shortFloor" /\ Done /\ V.frozen[1] /\ Row(1).status = 4)
NeverFunded == ~(scenario = "repeat" /\ Done /\ V.frozen[1] /\ Actual(1) = 100)
NeverStillPrepared == ~(scenario = "stillPrepared" /\ Done /\ ~V.frozen[1] /\ Row(1).status = 2)
NeverPendingPull == ~(scenario = "pull" /\ Done /\ V.frozen[1] /\ Actual(1) = 100)
NeverSurplus == ~(scenario = "clearRace" /\ last = "clear" /\ V.paused /\ Actual(1) = 101)
NeverRevoked == ~(scenario = "clearRace" /\ last = "revoked" /\ V.frozen[1] /\ Actual(1) = 100)
NeverMisbound == ~(scenario = "clearRace" /\ last = "mismatch" /\ V.frozen[1] /\ Actual(1) = 100)
NeverSameMovement == ~(scenario = "readRace" /\ Done /\ Row(1).status = 1
                      /\ last = "blocked" /\ ~V.frozen[1])
NeverOtherMovement == ~(scenario = "readRace" /\ Done /\ Row(2).status = 1
                       /\ last = "audit" /\ V.frozen[1])
NeverCross == ~(scenario = "cross" /\ Row(2).status = 2 /\ ~V.frozen[1] /\ V.paused)
=============================================================================
