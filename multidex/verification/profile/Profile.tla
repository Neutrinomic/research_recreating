------------------------------ MODULE Profile ------------------------------
EXTENDS Naturals, Sequences, FiniteSets

IC == INSTANCE ICRules
Q == INSTANCE ICQuery
I == INSTANCE ICIngress
R == INSTANCE Rechain
C == INSTANCE ICClock

CONSTANT Fault
VARIABLE s
vars == <<s>>
Users == 1..3
Guest == 0
Alice == 1
Bo == 2
Cy == 3
Limit == 2
Grace == 7 * 86400
Routes == {"direct", "pull", "push"}
Financial == {"prepare", "credit", "unproved", "withdraw"}
Owners == <<"venue", "profiles">>

\* Arbitrary market texts represented by their Unicode scalar counts.
Default == [last |-> 0, recent |-> <<>>]
Local == [last |-> 9, recent |-> <<9,11,12>>]
Maximum == [last |-> 32, recent |-> <<32,32,32,32,32,32,32,32>>]
BadLast == [Maximum EXCEPT !.last = 33]
BadRecent == [Maximum EXCEPT !.recent[8] = 33]
TooMany == [Maximum EXCEPT !.recent = Append(@, 1)]
Valid(p) == /\ p.last <= 32
            /\ Len(p.recent) <= 8
            /\ \A i \in DOMAIN p.recent : p.recent[i] <= 32

Empty == [gen |-> 0, changes |-> 0, name |-> 0, avatar |-> 0,
          joined |-> 0, seen |-> 0, prefs |-> Default]
Initial == [venue |-> [seat |-> FALSE, posted |-> 0, balance |-> 0,
                       withdrawn |-> 0, route |-> "none"],
            profiles |-> [rows |-> [u \in Users |-> Empty],
                          order |-> <<>>, seq |-> 0, paid |-> FALSE, next |-> 0]]
Init == s = [phase |-> "start", chain |-> R!Start(Initial),
             clock |-> C!Start({"venue"}, 0), valid |-> TRUE,
             lost |-> FALSE, route |-> "none", alarm |-> 0, dirty |-> FALSE, notices |-> 0]
Now == C!Now(s.clock, "venue")
P == s.chain.memory.profiles
V == s.chain.memory.venue
A == P.rows[Alice]
Phase(ph) == s.phase = ph
Paid(d, u) == u = Alice /\ d.paid
Keys(q) == {q[i] : i \in DOMAIN q}
Remove(q, u) == SelectSeq(q, LAMBDA v : v # u)
Expired(d, u, t) ==
    /\ d.rows[u].gen # 0 /\ ~Paid(d, u)
    /\ IF Fault = "boundary" THEN t > d.rows[u].seen + Grace
       ELSE t >= d.rows[u].seen + Grace
Drop(d, u) == [d EXCEPT !.rows[u] = Empty, !.order = Remove(@, u)]
SweepOne(d, t) ==
    IF d.order = <<>> \/ t < d.next THEN d
    ELSE IF Expired(d, Head(d.order), t) THEN
         [Drop(d, Head(d.order)) EXCEPT !.next = IF Fault = "unbounded" THEN 0 ELSE t + 2]
         ELSE d

Promote(d, t) ==
    LET live == IF Expired(d, Alice, t) /\ Fault # "resurrect"
                THEN Drop(d, Alice) ELSE d
    IN [live EXCEPT !.paid = TRUE, !.order = Remove(@, Alice),
            !.rows[Alice].changes = IF Fault = "reset" THEN 0 ELSE @]

\* Fresh names stand for opaque draws. No caller data is used as an avatar seed.
\* Draws one and four collide when Alice and Cy coexist under pressure.
Draw(g) == IF g = 4 THEN 1 ELSE g
Write(d, a) ==
    LET u == a.who
        old == d.rows[u]
        fresh == old.gen = 0
        q == Remove(d.order, u)
        full == ~Paid(d, u) /\ Len(q) = Limit
        victim == IF full THEN IF Fault = "lru" THEN q[Limit] ELSE Head(q) ELSE u
        room == IF full /\ Fault # "cap" THEN Drop(d, victim) ELSE d
        seed == a.op = "open" /\ a.prefs # Default /\
                (old.prefs = Default \/ Fault = "clobber") /\ Fault # "ignore"
        increment == fresh \/ seed \/ a.op # "open" \/ Fault = "touch"
        g == IF increment THEN IF Fault = "reuse" THEN old.gen + 1 ELSE d.seq + 1
             ELSE old.gen
        rename == a.op = "rename"
        name == IF fresh \/ rename THEN Draw(g) ELSE old.name
        row == [gen |-> g, name |-> name,
                avatar |-> IF rename /\ Fault = "avatar" THEN old.avatar ELSE name,
                joined |-> IF fresh THEN a.now ELSE old.joined, seen |-> a.now,
                changes |-> IF rename THEN old.changes + 1 ELSE old.changes,
                prefs |-> IF a.op = "prefs" \/ seed THEN a.prefs ELSE old.prefs]
        target == IF Fault = "scope" /\ rename THEN Bo ELSE u
    IN [room EXCEPT !.rows[target] = row, !.seq = @ + 1,
            !.order = IF Paid(d, u) THEN @ ELSE Append(Remove(@, u), u)]

Edit(d, a) ==
    IF a.op = "sweep" THEN
        LET one == SweepOne(d, a.now)
        IN R!Accept(IF Fault = "unbounded" THEN SweepOne(one, a.now) ELSE one)
    ELSE IF a.who = Guest THEN
        IF Fault = "guest" THEN R!Accept(d) ELSE R!Refuse("anonymous")
    ELSE LET u == a.who
             live == IF Expired(d, u, a.now) /\ Fault # "lazy" THEN Drop(d, u) ELSE d
             old == live.rows[u]
         IN IF a.op # "open" /\ (old.gen = 0 \/ (a.expected # old.gen /\ Fault # "cas"))
            THEN R!Refuse("missing or stale")
            ELSE IF a.op = "rename" /\ old.changes >= 5 /\ Fault # "quota"
            THEN R!Refuse("quota")
            ELSE IF a.op \in {"prefs","open"} /\ ~Valid(a.prefs) /\ Fault # "size"
            THEN R!Refuse("length")
            ELSE R!Accept(Write(live, a))

\* Single unit, single receipt. Verification of ICRC evidence is an input.
Money(v, a) ==
    CASE a.op = "prepare" -> R!Accept([v EXCEPT !.seat = TRUE])
      [] a.op = "withdraw" -> IF v.balance = 1
                             THEN R!Accept([v EXCEPT !.balance = 0, !.withdrawn = 1])
                             ELSE R!Refuse("empty")
      [] OTHER -> IF (a.op = "unproved" /\ Fault # "proof") \/
                     (v.posted # 0 /\ Fault # "twice")
                  THEN R!Refuse("no new receipt")
                  ELSE R!Accept([v EXCEPT !.seat = TRUE, !.posted = @ + 1,
                                         !.balance = @ + 1, !.route = a.route])

Reduce(owner, d, a) ==
    IF owner = "venue" THEN Money(d, a)
    ELSE IF a.op \notin Financial THEN Edit(d, a)
    ELSE IF (a.op = "credit" /\ ~(a.route = "push" /\ Fault = "push")) \/
            (a.op = "prepare" /\ Fault = "early")
         THEN R!Accept(Promote(d, a.now))
         ELSE R!Accept(d)

Request(op, u, gen, prefs, route) ==
    [op |-> op, who |-> u, expected |-> gen, now |-> Now, prefs |-> prefs, route |-> route]
Login(p) == Request("open", Alice, 0, p, "none")
Open(u) == Request("open", u, 0, Default, "none")
Rename(u, gen) == Request("rename", u, gen, Default, "none")
Prefs(gen, value) == Request("prefs", Alice, gen, value, "none")
Post(op, path) == Request(op, Alice, 0, Default, path)
Upkeep == Request("sweep", Guest, 0, Default, "none")

\* The financial projection is journalled. Cosmetic edits are Store transitions.
Apply(a, mode) ==
    IF a.op \in Financial THEN R!Dispatch(s.chain, Owners, a, Reduce, mode # "busy", FALSE)
    ELSE LET local == R!Transition(s.chain.memory, <<"profiles">>, a, Reduce, FALSE)
             image == [s.chain EXCEPT !.memory = local.state]
             forged == IF Fault = "grant" THEN [image EXCEPT !.memory.venue.balance = 1]
                       ELSE image
         IN [kind |-> local.kind, state |-> forged]

\* Independent frame and effect checks at the actual IC message boundary.
LocalEffect(a, d) ==
    LET u == a.who
        old == P.rows[u]
        row == d.rows[u]
        exists == old.gen > 0 /\ (Paid(P, u) \/ Now < old.seen + Grace)
        create == ~exists
        seed == a.op = "open" /\ (create \/ old.prefs = Default)
        writes == create \/ a.op # "open" \/ (seed /\ a.prefs # Default)
        evict == create /\ ~Paid(P,u) /\ u \notin Keys(P.order) /\ Len(P.order) = Limit
    IN /\ d.paid = P.paid
       /\ d.seq = P.seq + 1 /\ d.next = P.next
       /\ row.gen = IF writes THEN P.seq + 1 ELSE old.gen
       /\ row.joined = IF create THEN Now ELSE old.joined
       /\ row.seen = Now
       /\ row.changes = IF create THEN 0 ELSE IF a.op = "rename"
                        THEN old.changes + 1 ELSE old.changes
       /\ row.prefs = IF seed \/ a.op = "prefs" THEN a.prefs ELSE old.prefs
       /\ (exists /\ a.op # "rename" => row.name = old.name)
       /\ (exists /\ a.op = "rename" => row.name # old.name)
       /\ (IF Paid(d,u) THEN d.order = P.order ELSE d.order[Len(d.order)] = u)
       /\ \A v \in Users \ {u} :
             d.rows[v] = IF evict /\ v = Head(P.order) THEN Empty ELSE P.rows[v]

Effect(a, result) ==
    LET d == result.state.memory.profiles
        v == result.state.memory.venue
    IN IF a.op \in Financial THEN
          /\ R!Frame(s.chain, Owners, a, result)
          /\ d.seq = P.seq /\ d.next = P.next
          /\ \A u \in {Bo,Cy} : d.rows[u] = P.rows[u]
          /\ IF a.op = "credit" THEN
                 /\ v.posted = 1 /\ v.balance = 1 /\ v.route = a.route /\ d.paid
                 /\ d.rows[Alice] = IF ~P.paid /\ Now >= A.seen + Grace THEN Empty ELSE A
             ELSE d = P
       ELSE /\ v = V /\ result.state.history = s.chain.history
            /\ IF a.op = "sweep" THEN
                  IF P.order = <<>> \/ Now < P.next THEN d = P
                  ELSE LET first == Head(P.order)
                       IN d = IF Now >= P.rows[first].seen + Grace
                              THEN [Drop(P, first) EXCEPT !.next = Now + 2] ELSE P
               ELSE LocalEffect(a, d)

\* Reactor work lease. Zero represents no deadline, never a draft deadline.
Deadline(d) ==
    IF d.order = <<>> THEN 0
    ELSE LET expiry == d.rows[Head(d.order)].seen + Grace
         IN IF expiry >= d.next THEN expiry ELSE d.next
Notify(old, new) ==
    /\ new > 0
    /\ \/ old = 0 /\ Fault # "initialWake"
       \/ old > new /\ Fault # "earlier"
       \/ old = new /\ Fault = "equalWake"
       \/ old > 0 /\ old < new /\ Fault = "lateWake"

\* A successful local write may mark the lease dirty for immediate refresh.
\* A credit only removes a draft. The previous alarm can safely fire early.
Step(a, to, wanted, mode) ==
    LET r == Apply(a, mode)
        returns == mode # "trap"
        after == IC!Commit(s.chain, r.state, returns \/ Fault = "rollback", TRUE)
        \* Internal posting and upkeep turns have no modeled user envelope.
        observed == IF a.op \in Financial \cup {"sweep"} THEN "internal"
                    ELSE LET call == I!Start(I!Receive(I!Entry(Now+60), Now), Now)
                             reply == I!Respond(call, Now, IF returns THEN "replied" ELSE "rejected", r.kind)
                         IN IF mode = "lost" THEN I!Forget(reply).status ELSE reply.status
        old == Deadline(P)
        next == Deadline(after.memory.profiles)
        local == a.op \in {"open","rename","prefs"}
        committed == r.kind = "commit" /\ returns
        notify == committed /\ ((local /\ Notify(old, next)) \/
                                (a.op = "credit" /\ Fault = "creditWake"))
        ok == /\ r.kind = wanted
              /\ (notify = (committed /\ local /\ next # 0 /\ (old = 0 \/ next < old)))
              /\ (a.op = "sweep" => old # 0 /\ old <= Now)
              /\ ((observed = "done") = (mode = "lost"))
              /\ IF wanted = "commit" /\ returns THEN Effect(a, r) ELSE after = s.chain
    IN s' = [s EXCEPT !.chain = after, !.phase = to, !.valid = @ /\ ok,
                      !.alarm = IF a.op = "sweep" THEN next ELSE @,
                      !.dirty = IF a.op = "sweep" THEN FALSE ELSE @ \/ notify,
                      !.notices = IF notify THEN @ + 1 ELSE @,
                      !.lost = @ \/ observed = "done",
                      !.route = IF a.route \in Routes THEN a.route ELSE @]
Do(a, to) == Step(a, to, "commit", "ok")
No(a, to) == Step(a, to, "refusal", "ok")
Tick(t, to) == s' = [s EXCEPT !.phase = to, !.clock = C!Advance(@, "venue", t)]

\* Snapshot only. Neither seat status nor a read can create or refresh a draft.
Read(u, wanted, to) ==
    LET view == Q!Enter("Replica", [venue |-> Q!Image(1, TRUE, P)], "query",
                         "venue", u, "ordinary")
        who == IF Fault = "leak" THEN Alice ELSE view.sender
        d == view.work
        row == IF who = Guest THEN Empty
               ELSE IF Expired(d, who, Now) /\ Fault # "visible" THEN Empty ELSE d.rows[who]
    IN s' = [s EXCEPT !.phase = to, !.valid = @ /\ row = wanted]

\* Scheduler refresh reads the retained root again. A due stale alarm
\* cannot authorize a sweep of a renewed card. Rebind discards cached time.
Publish(to, rebind) ==
    LET alarm == IF rebind /\ Fault = "cached" THEN s.alarm
                 ELSE IF ~rebind /\ Fault = "forgetAlarm" THEN 0 ELSE Deadline(P)
    IN s' = [s EXCEPT !.phase = to, !.alarm = alarm, !.dirty = FALSE,
                      !.valid = @ /\ alarm = Deadline(P)]
Serve(to) ==
    IF (Deadline(P) > 0 /\ Deadline(P) <= Now) \/
       (Fault = "premature" /\ s.alarm > 0 /\ s.alarm <= Now)
    THEN Do(Upkeep, to) ELSE Publish(to, FALSE)

Edits ==
    \/ Phase("start") /\ No(Open(Guest), "anonymous")
    \/ Phase("start") /\ No(Rename(Alice, 0), "missing")
    \/ Phase("start") /\ Do(Open(Alice), "draft")
    \/ Phase("start") /\ Do(Login(Local), "firstLocal")
    \/ Phase("draft") /\ Do(Login(Local), "emptyLocal")
    \/ Phase("saved") /\ Do(Login(Local), "server")
    \/ Phase("draft") /\ No(Login(BadLast), "badLocal")
    \/ Phase("saved") /\ Read(Alice, A, "visible")
    \/ Phase("saved") /\ Read(Bo, Empty, "private")
    \/ Phase("saved") /\ Read(Guest, Empty, "secret")
    \/ Phase("draft") /\ Do(Open(Bo), "second")
    \/ Phase("second") /\ No(Rename(Bo, 1), "foreign")
    \/ Phase("draft") /\ Step(Rename(Alice, 1), "nameTrap", "commit", "trap")
    \/ Phase("draft") /\ Step(Rename(Alice, 1), "lost", "commit", "lost")
    \/ Phase("lost") /\ No(Rename(Alice, 1), "renamed")
    \/ Phase("renamed") /\ A.changes < 5 /\ Do(Rename(Alice, A.gen), "renamed")
    \/ Phase("renamed") /\ A.changes = 5 /\ No(Rename(Alice, A.gen), "quota")
    \/ Phase("renamed") /\ A.changes = 1 /\ Do(Prefs(A.gen, Maximum), "saved")
    \/ Phase("saved") /\ No(Prefs(A.gen - 1, Default), "stale")
    \/ Phase("saved") /\ No(Prefs(A.gen, TooMany), "many")
    \/ Phase("saved") /\ No(Prefs(A.gen, BadRecent), "badRecent")
    \/ Phase("saved") /\ No(Prefs(A.gen, BadLast), "badLast")
    \/ Phase("saved") /\ Do(Open(Alice), "refresh")

Pressure ==
    \/ Phase("second") /\ Do(Open(Cy), "evicted")
    \/ Phase("second") /\ Do(Open(Alice), "recent")
    \/ Phase("recent") /\ Do(Open(Cy), "kept")
    \/ Phase("evicted") /\ Do(Open(Alice), "back")
    \/ Phase("back") /\ No(Prefs(1, Maximum), "oldToken")
    \/ Phase("second") /\ Tick(Grace-1, "near")
    \/ Phase("near") /\ Serve("early")
    \/ Phase("early") /\ Read(Alice, A, "passive")
    \/ s.phase \in {"early","passive"} /\ Tick(Grace, "due")
    \/ Phase("due") /\ Read(Alice, Empty, "invisible")
    \/ Phase("due") /\ Serve("one")
    \/ Phase("one") /\ Tick(Grace+2, "later")
    \/ Phase("later") /\ Serve("both")
    \/ Phase("due") /\ Do(Open(Alice), "renew")
    \/ Phase("due") /\ No(Rename(Alice, 1), "aged")
    \/ Phase("near") /\ Do(Open(Alice), "active")
    \/ Phase("active") /\ Tick(Grace, "boundary")
    \/ Phase("boundary") /\ Serve("spared")

Funding ==
    \/ s.phase \in {"start", "saved"} /\ \E route \in {"pull", "push"} :
           Do(Post("prepare", route), "prepared")
    \/ s.phase \in {"start", "saved"} /\ Do(Post("credit", "direct"), "funded")
    \/ Phase("prepared") /\ No(Post("unproved", s.route), "uncertain")
    \/ Phase("prepared") /\ ~P.paid /\ A.gen > 0 /\ Tick(Grace, "idle")
    \/ Phase("idle") /\ Do(Post("credit", s.route), "cleared")
    \/ Phase("prepared") /\ A.gen > 0 /\ Do(Open(Bo), "compete")
    \/ Phase("compete") /\ Do(Open(Cy), "crowded")
    \/ s.phase \in {"prepared","uncertain","compete","crowded","failed","busy"}
        /\ Do(Post("credit", s.route), "funded")
    \/ Phase("prepared") /\ Step(Post("credit", s.route), "failed", "commit", "trap")
    \/ Phase("prepared") /\ Step(Post("credit", s.route), "busy", "busy", "busy")
    \/ Phase("funded") /\ No(Post("credit", s.route), "duplicate")
    \/ Phase("funded") /\ A.gen = 0 /\ Do(Open(Alice), "afterCredit")
    \/ s.phase \in {"funded", "afterCredit"} /\ A.gen > 0 /\ Do(Post("withdraw", s.route), "empty")
    \/ Phase("empty") /\ Tick(Grace+60, "old")
    \/ Phase("funded") /\ A = Empty /\ Do(Post("withdraw", s.route), "zero")
    \/ Phase("zero") /\ Do(Login(Local), "lateOpen")
    \/ Phase("old") /\ Read(Alice, A, "durable")
    \/ Phase("old") /\ Serve("swept")
    \/ Phase("swept") /\ Do(Open(Bo), "peer")
    \/ Phase("peer") /\ Do(Open(Cy), "full")
    \/ Phase("full") /\ Do(Open(Alice), "permanent")
    \/ Phase("permanent") /\ Do(Prefs(A.gen, Default), "edited")

\* The bounded alarm branch becomes quiescent after the chosen write.
\* Check first publication, later and equal renewals, deletion of the head,
\* deletion of the last draft, stale delivery and a fresh KEEP binding.
AlarmCases ==
    \/ Phase("draft") /\ Publish("armed", FALSE)
    \/ Phase("armed") /\ Do(Open(Alice), "sameAlarm")
    \/ Phase("armed") /\ Tick(1, "touch")
    \/ Phase("touch") /\ Do(Open(Alice), "laterAlarm")
    \/ Phase("touch") /\ Do(Post("credit","direct"), "emptyAlarm")
    \/ Phase("touch") /\ Do(Open(Bo), "pair")
    \/ Phase("pair") /\ Do(Post("credit","direct"), "remainingAlarm")
    \/ s.phase \in {"laterAlarm","emptyAlarm","remainingAlarm"} /\ Publish("rebound", TRUE)
    \/ Phase("one") /\ Publish("backoff", TRUE)
Watch == s.phase \in {"sameAlarm","laterAlarm","emptyAlarm","remainingAlarm",
                       "rebound","backoff","delivered","republished"}
Drive ==
    /\ Watch
    /\ IF s.dirty \/ (s.alarm > 0 /\ s.alarm <= Now) THEN
          /\ Fault # "stall"
          /\ Serve("republished")
       ELSE IF s.alarm > 0 THEN Tick(s.alarm, "delivered")
       ELSE s' = [s EXCEPT !.phase = "done"]

Next == Edits \/ Pressure \/ Funding \/ AlarmCases \/ Drive \/ UNCHANGED s
Spec == Init /\ [][Next]_vars
FairSpec == Spec /\ WF_vars(Drive)
AlarmProgress == Watch ~> (Phase("done") /\ P.order = <<>> /\ s.alarm = 0 /\ ~s.dirty)

Replay == R!Replays([venue |-> Initial.venue], <<"venue">>, Reduce,
                     [memory |-> [venue |-> V], history |-> s.chain.history])
ProfileSafety ==
    /\ s.valid /\ Replay
    \* A published wake may be early. It cannot be absent or too late
    \* while a deadline exists, unless an immediate refresh is pending.
    /\ (Deadline(P) > 0 => s.dirty \/ (s.alarm > 0 /\ s.alarm <= Deadline(P)))
    /\ (Deadline(P) > 0 /\ Deadline(P) <= Now =>
          s.dirty \/ (s.alarm > 0 /\ s.alarm <= Now))
    \* Fixed grace and monotone time cannot move an existing deadline
    \* earlier via a normal touch. Check the comparator independently.
    /\ (Phase("armed") => Notify(Grace+1, Grace))
    /\ (Phase("one") => SweepOne(P, Grace+1) = P)
    /\ V.balance + V.withdrawn = V.posted /\ V.posted <= 1
    /\ P.paid = (V.posted = 1) /\ (P.paid => V.seat /\ V.route \in Routes)
    /\ Len(P.order) <= Limit /\ Cardinality(Keys(P.order)) = Len(P.order)
    /\ Keys(P.order) = {u \in Users : P.rows[u].gen > 0 /\ ~Paid(P,u)}
    /\ \A i, j \in DOMAIN P.order : i < j =>
          P.rows[P.order[i]].seen <= P.rows[P.order[j]].seen
    /\ \A u \in Users :
          LET row == P.rows[u]
          IN /\ row.gen <= P.seq /\ row.changes <= 5 /\ Valid(row.prefs)
             /\ row.joined <= row.seen /\ row.seen <= Now /\ row.name = row.avatar
             /\ IF row.gen = 0 THEN row = Empty
                ELSE row.name > 0 /\ \A v \in Users \ {u} : P.rows[v].gen # row.gen

NeverDirty == ~(Phase("draft") /\ s.dirty /\ s.notices = 1 /\ s.alarm = 0)
NeverEqual == ~(Phase("sameAlarm") /\ s.notices = 1 /\ ~s.dirty /\ s.alarm = Grace)
NeverLater == ~(Phase("laterAlarm") /\ s.notices = 1 /\ ~s.dirty /\ s.alarm = Grace /\ Deadline(P) = Grace+1)
NeverCredited == ~(Phase("remainingAlarm") /\ s.notices = 1 /\ ~s.dirty /\ s.alarm = Grace /\ Deadline(P) = Grace+1)
NeverLastCredit == ~(Phase("emptyAlarm") /\ s.notices = 1 /\ ~s.dirty /\ s.alarm = Grace /\ Deadline(P) = 0)
NeverRebound == ~(Phase("rebound") /\ Now = 1 /\ s.alarm = Grace+1 /\ A.gen = 1)
NeverBackoff == ~(Phase("backoff") /\ s.alarm = Grace+2)
NeverRepublished == ~(Phase("republished") /\ Now = Grace /\ A.gen = 1 /\ s.alarm = Grace+1)
NeverDrained == ~(Phase("done") /\ Now = Grace+1 /\ A = Empty /\ s.notices = 1)
NeverAnonymous == ~Phase("anonymous")
NeverFirstLocal == ~(Phase("firstLocal") /\ A.prefs = Local /\ A.gen = 1 /\ ~V.seat)
NeverEmptyLocal == ~(Phase("emptyLocal") /\ A.prefs = Local /\ A.gen = 2 /\ ~V.seat)
NeverServer == ~(Phase("server") /\ A.prefs = Maximum /\ A.gen = 3)
NeverPrivate == ~Phase("private")
NeverInvisible == ~(Phase("invisible") /\ A.gen = 1 /\ A.seen = 0)
NeverDraft == ~(Phase("draft") /\ ~V.seat /\ V.balance = 0 /\ A.gen = 1)
NeverForeign == ~(Phase("foreign") /\ A.changes = 0 /\ P.rows[Bo].changes = 0)
NeverEditTrap == ~(Phase("nameTrap") /\ A.changes = 0 /\ A.gen = 1)
NeverLost == ~(Phase("renamed") /\ s.lost /\ A.gen = 2 /\ A.changes = 1)
NeverQuota == ~(Phase("quota") /\ A.changes = 5 /\ A.gen = 6)
NeverMaximum == ~(Phase("saved") /\ A.prefs = Maximum /\ A.gen = 3)
NeverBadLast == ~(Phase("badLast") /\ A.prefs = Maximum)
NeverBadRecent == ~(Phase("badRecent") /\ A.prefs = Maximum)
NeverTooMany == ~(Phase("many") /\ A.prefs = Maximum)
NeverStale == ~(Phase("stale") /\ A.prefs = Maximum)
NeverEvicted == ~(Phase("evicted") /\ A = Empty /\ P.order = <<Bo,Cy>>)
NeverRetouch == ~(Phase("kept") /\ A.gen = 1 /\ P.order = <<Alice,Cy>> /\ A.name = P.rows[Cy].name)
NeverRecreated == ~(Phase("oldToken") /\ A.gen = 4 /\ A.prefs = Default)
NeverBefore == ~(Phase("early") /\ Len(P.order) = 2)
NeverOne == ~(Phase("one") /\ A = Empty /\ P.order = <<Bo>>)
NeverBoth == ~(Phase("both") /\ P.order = <<>>)
NeverRenewed == ~(Phase("renew") /\ A.gen = 3 /\ A.joined = Grace)
NeverSpared == ~(Phase("spared") /\ A.gen = 1 /\ P.order = <<Alice>>)
NeverPrepared == ~(Phase("prepared") /\ V.seat /\ ~P.paid /\ A.gen = 3)
NeverUncertain == ~(Phase("uncertain") /\ ~P.paid /\ V.balance = 0)
NeverBusy == ~(Phase("busy") /\ ~P.paid /\ A.prefs = Maximum)
NeverCreditTrap == ~(Phase("failed") /\ ~P.paid /\ V.posted = 0)
NeverBare == ~(Phase("funded") /\ P.paid /\ A = Empty)
NeverExpiredCredit == ~(Phase("cleared") /\ P.paid /\ A = Empty)
NeverDuplicate == ~(Phase("duplicate") /\ V.posted = 1 /\ P.paid)
NeverDirect == ~(Phase("permanent") /\ V.route = "direct" /\ V.balance = 0 /\ A.gen = 3)
NeverPull == ~(Phase("permanent") /\ V.route = "pull" /\ A.changes = 1 /\ A.prefs = Maximum)
NeverPush == ~(Phase("permanent") /\ V.route = "push" /\ A.changes = 1 /\ A.prefs = Maximum)
NeverLateOpen == ~(Phase("lateOpen") /\ P.paid /\ A.prefs = Local /\ V.balance = 0)
NeverEdited == ~(Phase("edited") /\ P.paid /\ A.prefs = Default /\ A.changes = 1)
=============================================================================
