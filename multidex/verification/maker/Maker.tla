------------------------------- MODULE Maker -------------------------------
EXTENDS Integers, Sequences, FiniteSets
R == INSTANCE Rechain
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES scenario, step, journal, reply, correct, phase, call, draft, out
vars == <<scenario,step,journal,reply,correct,phase,call,draft,out>>

People == 1..2
Owners == <<"venue","lease">>
Limit(k,n) == [key |-> k, target |-> 0, asset |-> 1, side |-> "ask",
               qty |-> n, price |-> 2, kind |-> "limit", deadline |-> 0]
Post(k,p) == [Limit(k,1) EXCEPT !.kind = "post", !.price = p]
Old == [Limit(1,2) EXCEPT !.deadline = 3]
Change(n) == [Limit(2,n) EXCEPT !.target = 1]
Row(who,q,outcome) == [who |-> who, q |-> q, ack |-> outcome, status |-> outcome]
Initial == [venue |-> [rows |-> <<Row(1,Old,"open")>>, free |-> <<32,34>>,
                       held |-> <<2,0>>, proceeds |-> <<0,0>>, depth |-> 1,
                       closes |-> 0], lease |-> [until |-> <<2,2>>, hits |-> <<0,0>>], other |-> 42]
V == journal.memory.venue

\* A receipt includes both the immutable submitted terms and the original
\* decision. The current status of an old order can change independently.
Find(d,who,key) ==
    LET hits == {i \in DOMAIN d.rows :
                 d.rows[i].q.key = key /\ (d.rows[i].who = who \/ Fault = "owner")}
    IN IF hits = {} THEN 0 ELSE CHOOSE i \in hits : TRUE
Expired(q,t) == q.deadline # 0 /\ (IF Fault = "boundary" THEN t > q.deadline ELSE t >= q.deadline)
Close(d,i,why) ==
    LET old == d.rows[i]
        p == old.who
    IN [d EXCEPT !.rows[i].status = why, !.closes = @ + 1,
                 !.held[p] = @ - old.q.qty, !.free[p] = @ + old.q.qty]
Record(d,a,outcome) ==
    [d EXCEPT !.rows = Append(@,Row(a.who,a.item,outcome))]
Place(d,a) ==
    LET q == a.item
        p == a.who
        crosses == q.price = 1 /\ d.depth = 1
        holding == Record(d,a,"open")
        filled == Record(d,a,"filled")
        fail == CASE a.paused /\ Fault # "pause" -> "paused"
                  [] Expired(q,a.now) -> "deadline"
                  [] q.kind \notin {"limit","post"} \/ q.qty = 0 -> "invalid"
                  [] Len(d.rows) >= a.cap -> "capacity"
                  [] q.qty > d.free[p] -> "funds"
                  [] OTHER -> ""
    IN CASE fail # "" -> R!Refuse(fail)
         [] q.kind = "post" /\ crosses /\ Fault # "take" -> R!Accept(Record(d,a,"killed"))
         [] crosses -> R!Accept([filled EXCEPT !.depth = 0, !.proceeds[p] = @ + 1,
                                               !.free[p] = @ - 1])
         [] OTHER -> R!Accept([holding EXCEPT !.free[p] = @ - q.qty,
                                !.held[p] = IF Fault = "hold" THEN @ ELSE @ + q.qty])
Cancel(d,a) ==
    LET q == a.item
        i == Find(d,a.who,q.target)
    IN IF i = 0 THEN R!Refuse("unknown")
       ELSE LET old == d.rows[i]
                same == q.asset = old.q.asset /\ q.side = old.q.side /\ q.kind = "limit"
            IN CASE old.status # "open" /\ Fault # "twice" -> R!Refuse("closed")
                 [] ~same /\ Fault # "side" -> R!Refuse("terms")
                 [] Expired(old.q,a.now) /\ Fault # "old" -> R!Accept(Close(d,i,"expired"))
                 [] OTHER -> R!Accept(Close(d,i,"cancelled"))
Venue(d,a) ==
    LET q == a.item
        i == Find(d,a.who,q.key)
    IN CASE q.key = 0 -> R!Refuse("invalid")
         [] i # 0 /\ Fault # "duplicate" ->
                IF d.rows[i].q = q \/ Fault = "conflict"
                THEN R!Refuse("replay") ELSE R!Refuse("conflict")
         [] a.part = "cancel" -> Cancel(d,a)
         [] OTHER -> Place(d,a)
Lease(d,a) ==
    LET p == a.who
    IN IF ~a.lease THEN R!Refuse("lease")
       ELSE R!Accept(IF a.now >= d.until[p] /\ Fault # "rearm" THEN d
                     ELSE [d EXCEPT !.until[p] = a.now + 2, !.hits[p] = @ + 1])
Reduce(owner,d,a) == IF owner = "venue" THEN Venue(d,a) ELSE Lease(d,a)

\* Cancel and place are two synchronous decisions within the same IC turn.
\* Each decision has a joint owner plan. A refusal by either reducer must
\* leave both owners and the record sequence unchanged.
Dispatch(j,a) ==
    LET r == R!Dispatch(j, Owners, a, Reduce, a.admit, FALSE)
        d == r.state.memory.venue
        k == Find(d,a.who,a.item.key)
        result == CASE r.kind = "busy" -> <<"busy",0>>
                    [] r.kind = "refusal" /\ r.reason # "replay" -> <<r.reason,0>>
                    [] r.kind = "refusal" /\ Fault = "recheck" /\ a.paused -> <<"paused",0>>
                    [] k = 0 -> <<d.rows[1].status,0>>
                    [] OTHER -> <<d.rows[k].ack,k>>
        badBook == Fault = "splitBook" /\ r.reason = "lease"
        badLease == Fault = "splitLease" /\ r.kind = "refusal" /\ r.reason # "lease"
        partial == IF badBook THEN R!Dispatch(j,<<"venue">>,a,Reduce,TRUE,FALSE).state
                   ELSE IF badLease THEN R!Dispatch(j,<<"lease">>,a,Reduce,TRUE,FALSE).state
                   ELSE r.state
    IN [j |-> partial, result |-> result, ok |-> r.kind = "commit",
        frame |-> R!Frame(j,Owners,a,[r EXCEPT !.state = partial])]
One(j,a) ==
    IF a.item.target = 0 THEN Dispatch(j,a)
    ELSE LET first == Dispatch(j,[a EXCEPT !.part = "cancel"])
         IN IF ~first.ok \/ first.result[1] = "expired" THEN first
            ELSE LET second == Dispatch(first.j,[a EXCEPT !.admit = a.placeRoom])
                 IN IF second.ok THEN [second EXCEPT !.frame = @ /\ first.frame]
                    ELSE [second EXCEPT !.result = <<<<"cancelled",second.result[1]>>,0>>,
                           !.j = IF Fault = "restore" THEN j ELSE @,
                           !.frame = @ /\ first.frame]

\* Independent literal outcome vectors. A zero receipt number means there is
\* no new receipt. The ID never changes on replay or failure recovery.
O(i) == <<"open",i>>
No(reason) == <<reason,0>>
Failed(reason) == <<<<"cancelled",reason>>,0>>
Call(items,want,count) ==
    [who |-> 1, items |-> items, now |-> 1, paused |-> FALSE, admit |-> TRUE,
     trap |-> FALSE, lost |-> FALSE, lease |-> TRUE, cap |-> 33,
     placeRoom |-> TRUE, want |-> want, count |-> count]
Ask(q,result,count) == Call(<<q>>,<<result>>,count)
Lost(c) == [c EXCEPT !.lost = TRUE]
Retry(c) == [c EXCEPT !.now = 3, !.paused = TRUE]
Trap(c) == [c EXCEPT !.trap = TRUE, !.count = 0]
Boundary(n) ==
    Call([i \in 1..n |-> Limit(i+1,1)],
         [i \in 1..n |-> IF n > 32 THEN No("oversize") ELSE O(i+1)],
         IF n > 32 THEN 0 ELSE n)
Good == Ask(Change(33),O(2),2)
Poor == Ask(Change(35),Failed("funds"),1)
Paused == [Ask(Change(1),Failed("paused"),1) EXCEPT !.paused = TRUE]
Late == Ask([Change(1) EXCEPT !.deadline = 1],Failed("deadline"),1)
Cross == [Limit(5,1) EXCEPT !.price = 1]
Mixed == Call(<<Limit(2,2),Limit(3,0),Post(4,1),Cross,Post(6,1),Limit(2,2),Limit(2,3)>>,
              <<O(2),No("invalid"),<<"killed",3>>,<<"filled",4>>,O(5),O(2),No("conflict")>>,4)
Changed(q) == {[q EXCEPT !.price = 3], [q EXCEPT !.qty = 4], [q EXCEPT !.side = "bid"],
               [q EXCEPT !.asset = 2], [q EXCEPT !.kind = "post"], [q EXCEPT !.deadline = 5],
               [q EXCEPT !.target = IF @ = 0 THEN 1 ELSE 0]}
Conflicts(q) == {Ask(v,No("conflict"),1) : v \in Changed(q)}
Closed(n) == Ask([Change(2) EXCEPT !.key = 3],No("closed"),n)
Plans ==
    [boundary |-> <<{Boundary(n) : n \in {0,1,2,31,32,33}}>>,
     mixed |-> <<{Mixed},{Mixed}>>,
     slot |-> <<{[Call(<<Limit(4,1),Post(3,2)>>,<<O(2),No("capacity")>>,1) EXCEPT !.cap = 2]}>>,
     funds |-> <<{Call(<<Limit(2,31),Limit(3,3),Post(4,2)>>,<<O(2),No("funds"),O(3)>>,2)}>>,
     bulkTrap |-> <<{Trap(Mixed)},{Mixed}>>,
     lostBulk |-> <<{Lost(Boundary(2))},{Retry(Boundary(2))}>>,
     pause |-> <<{[Ask(Limit(3,1),No("paused"),0) EXCEPT !.paused = TRUE]}>>,
     deadline |-> <<{Ask([Limit(2,1) EXCEPT !.deadline = 1],No("deadline"),0)}>>,
     owner |-> <<{Boundary(1)},{[Ask(Limit(2,1),O(3),2) EXCEPT !.who = 2]}>>,
     changed |-> <<{Boundary(1)},Conflicts(Limit(2,1))>>,
     foreign |-> <<{[Ask(Change(1),No("unknown"),0) EXCEPT !.who = 2]}>>,
     same |-> <<{Ask([Change(1) EXCEPT !.key = 1],No("conflict"),0)}>>,
     used |-> <<{Boundary(1)},{Ask(Change(1),No("conflict"),1)}>>,
     side |-> <<{Ask([Change(1) EXCEPT !.side = "bid"],No("terms"),0),
                 Ask([Change(1) EXCEPT !.asset = 2],No("terms"),0)}>>,
     expiry |-> <<{[Ask(Change(1),No("expired"),1) EXCEPT !.now = 3]},
                   {[Closed(1) EXCEPT !.now = 3]}>>,
     busy |-> <<{[Ask(Change(33),No("busy"),0) EXCEPT !.admit = FALSE]},{Good}>>,
     trap |-> <<{Trap(Good)},{Good}>>,
     success |-> <<{Lost(Good)},{Retry(Good)},{[Closed(2) EXCEPT !.now = 3]}>>,
     failure |-> <<{Lost(Poor)},{Retry(Ask(Change(35),No("closed"),1))},{[Closed(1) EXCEPT !.now = 3]}>>,
     failedChange |-> <<{Lost(Poor)},{Ask(Change(1),No("closed"),1)}>>,
     paused |-> <<{Lost(Paused)},{Ask(Change(1),No("closed"),1)}>>,
     late |-> <<{Lost(Late)},{Retry(Ask([Change(1) EXCEPT !.deadline = 1],No("closed"),1))}>>,
     lease |-> <<{[Ask(Change(33),No("lease"),0) EXCEPT !.lease = FALSE]},{Good}>>,
     secondBusy |-> <<{[Ask(Change(1),Failed("busy"),1) EXCEPT !.placeRoom = FALSE]},
                      {Ask(Change(1),No("closed"),1)}>>,
     changedTarget |-> <<{Good},{Ask([Change(33) EXCEPT !.target = 7],No("conflict"),2)}>>,
     inactive |-> <<{[Boundary(1) EXCEPT !.now = 2]}>>,
     original |-> <<{Good},{Retry(Ask(Old,O(1),2))}>>]
Done == step > Len(Plans[scenario])
Init ==
    /\ scenario \in DOMAIN Plans /\ step = 1
    /\ journal = R!Start(Initial) /\ reply = <<>> /\ correct = TRUE
    /\ phase = "idle" /\ call = Boundary(0) /\ draft = journal /\ out = <<>>

\* Microsteps are private to the IC message. No other request can observe a
\* provisional item. A separate bounded replay follows every returned call.
Begin ==
    /\ phase = "idle" /\ ~Done /\ call' \in Plans[scenario][step]
    /\ LET size == Len(call'.items)
       IN out' = IF size > 32 /\ Fault # "oversize"
                 THEN [i \in 1..size |-> <<"oversize",0>>] ELSE <<>>
    /\ phase' = "planning" /\ draft' = journal
    /\ UNCHANGED <<scenario,step,journal,reply,correct>>
Item ==
    /\ phase = "planning" /\ Len(out) < Len(call.items)
    /\ LET i == IF Fault = "reverse" THEN Len(call.items)-Len(out) ELSE Len(out)+1
           a == [who |-> call.who, item |-> call.items[i], now |-> call.now,
                 paused |-> call.paused, admit |-> call.admit, lease |-> call.lease,
                 cap |-> call.cap, placeRoom |-> call.placeRoom, part |-> "place"]
           result == One(draft,a)
       IN /\ draft' = result.j /\ out' = Append(out,result.result)
          /\ correct' = (result.frame /\ result.result = call.want[Len(out)+1])
    /\ UNCHANGED <<scenario,step,journal,reply,phase,call>>
Commit ==
    /\ phase = "planning" /\ Len(out) = Len(call.items)
    /\ LET saved == IC!Commit(journal,draft,~call.trap \/ Fault = "trap",TRUE)
           final == IF Fault = "drop" THEN [saved EXCEPT !.history = journal.history] ELSE saved
       IN /\ journal' = final
          /\ reply' = IF call.lost \/ call.trap THEN <<>> ELSE out
          /\ correct' = (out = call.want /\ Len(final.history) = call.count
                         /\ (call.trap => final = journal))
    /\ phase' = "audit" /\ draft' = R!Start(Initial)
    /\ UNCHANGED <<scenario,step,call,out>>
Replay ==
    /\ phase = "audit" /\ Len(draft.history) < Len(journal.history)
    /\ LET a == journal.history[Len(draft.history)+1]
           r == R!Dispatch(draft,Owners,a,Reduce,TRUE,FALSE)
       IN /\ draft' = r.state
          /\ correct' = (r.kind = "commit" /\ R!Frame(draft,Owners,a,r)
                    /\ R!Replays(draft.memory,Owners,Reduce,
                                 [memory |-> r.state.memory,history |-> <<a>>]))
    /\ UNCHANGED <<scenario,step,journal,reply,phase,call,out>>
Finish ==
    /\ phase = "audit" /\ Len(draft.history) = Len(journal.history)
    /\ correct' = (draft = journal)
    /\ phase' = "idle" /\ step' = step+1
    /\ UNCHANGED <<scenario,journal,reply,call,draft,out>>
Next == Begin \/ Item \/ Commit \/ Replay \/ Finish \/ (Done /\ UNCHANGED vars)

Held(p) ==
    LET open == {i \in DOMAIN V.rows : V.rows[i].who = p /\ V.rows[i].status = "open"}
    IN Cardinality(UNION {{<<i,k>> : k \in 1..V.rows[i].q.qty} : i \in open})
MakerSafety ==
    /\ correct /\ V.closes \in 0..1
    /\ V.closes = IF V.rows[1].status = "open" THEN 0 ELSE 1
    /\ V.depth + V.proceeds[1] + V.proceeds[2] = 1
    /\ \A p \in People :
        /\ V.free[p] >= 0 /\ V.held[p] = Held(p)
        /\ V.free[p] + V.held[p] + V.proceeds[p] = 34
    /\ \A i \in DOMAIN V.rows :
        LET t == V.rows[i]
        IN /\ t.q.key > 0
           /\ \A k \in 1..(i-1) : <<t.who,t.q.key>> # <<V.rows[k].who,V.rows[k].q.key>>
           /\ t.status = "filled" => t.q.kind = "limit" /\ t.q.qty = 1 /\ t.q.price = 1
           /\ t.q.target # 0 => V.rows[1].status = "cancelled" /\ t.who = 1
                                /\ t.q.side = Old.side /\ t.q.asset = Old.asset
    /\ journal.memory.other = 42
    /\ \A p \in People :
        LET live == {i \in DOMAIN journal.history :
                        journal.history[i].who = p /\ journal.history[i].now = 1}
        IN /\ journal.memory.lease.hits[p] = Cardinality(live)
           /\ journal.memory.lease.until[p] = IF live = {} THEN 2 ELSE 3
NeverFull == ~(scenario = "boundary" /\ Done /\ Len(reply) = 32 /\ V.free[1] = 0)
NeverOversize == ~(scenario = "boundary" /\ Done /\ Len(reply) = 33 /\ journal = R!Start(Initial))
NeverMixed == ~(scenario = "mixed" /\ Done /\ V.depth = 0 /\ V.held[1] = 5)
NeverSlot == ~(scenario = "slot" /\ Done /\ V.rows[2].q.key = 4)
NeverFunded == ~(scenario = "funds" /\ Done /\ V.free[1] = 0 /\ V.rows[3].q.key = 4)
NeverBulkTrap == ~(scenario = "bulkTrap" /\ step = 2 /\ journal = R!Start(Initial))
NeverTwoOwners == ~(scenario = "owner" /\ Done /\ V.rows[2].who # V.rows[3].who)
NeverConflict == ~(scenario = "changed" /\ Done /\ reply = <<No("conflict")>>)
NeverDeadline == ~(scenario = "deadline" /\ Done /\ reply = <<No("deadline")>>)
NeverForeign == ~(scenario = "foreign" /\ Done /\ V.closes = 0)
NeverExpired == ~(scenario = "expiry" /\ Done /\ V.rows[1].status = "expired" /\ V.free[1] = 34)
NeverBusy == ~(scenario = "busy" /\ step = 2 /\ V.closes = 0)
NeverLost == ~(scenario = "success" /\ step = 2 /\ reply = <<>> /\ V.closes = 1)
NeverRetry == ~(scenario = "success" /\ step = 3 /\ reply = <<O(2)>> /\ V.held[1] = 33)
NeverFailed == ~(scenario = "failure" /\ step = 3 /\ reply = <<No("closed")>> /\ V.free[1] = 34)
NeverPaused == ~(scenario = "paused" /\ Done /\ V.closes = 1 /\ V.held[1] = 0)
NeverLate == ~(scenario = "late" /\ Done /\ V.closes = 1 /\ V.held[1] = 0)
NeverLease == ~(scenario = "lease" /\ step = 2 /\ journal = R!Start(Initial))
NeverSplit == ~(scenario = "secondBusy" /\ step = 2 /\ V.closes = 1
               /\ journal.memory.lease.hits = <<1,0>> /\ reply = <<Failed("busy")>>)
NeverNoRenew == ~(scenario = "deadline" /\ Done /\ journal.memory.lease.hits = <<0,0>>)
NeverInactive == ~(scenario = "inactive" /\ Done /\ V.held[1] = 3 /\ journal.memory.lease.until[1] = 2)
NeverBulkRetry == ~(scenario = "lostBulk" /\ Done /\ reply = <<O(2),O(3)>> /\ V.held[1] = 4)
NeverOriginal == ~(scenario = "original" /\ Done /\ reply = <<O(1)>> /\ V.rows[1].status = "cancelled")
=============================================================================
