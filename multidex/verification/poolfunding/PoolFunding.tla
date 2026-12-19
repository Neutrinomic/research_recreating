----------------------------- MODULE PoolFunding -----------------------------
EXTENDS Integers, Sequences
IC == INSTANCE ICRules
I == INSTANCE ICIngress
R == INSTANCE Rechain
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* J-05, J-14 and ownership in M-01. All quote values use ckUSDC atoms.
\* A name and mode are immutable. No pool ever holds a debt or live order.
U == 1000000
People == {1,2}
Owners == <<"venue","reserve","maker">>
Last == 65536
Legacy == 1024
Prefix == Last-Legacy-6
Remaining(c) == Last-Prefix-Len(c.history)
Action(op,w,k,id,n) ==
    [op |-> op, who |-> w, key |-> k, id |-> id, amount |-> n, name |-> "", isolated |-> FALSE]
Create(w) == [Action("create",w,11,0,0) EXCEPT !.name = "Markets", !.isolated = w=2]
Fund(w,id,n) == Action("fund",w,12,id,n)
Exit(w,id,n) == Action("return",w,13,id,n)
Other == Action("other",0,0,0,0)
Blank == [who |-> 0, name |-> "", isolated |-> FALSE, cash |-> 0]
Wallet == <<250*U,9*U>>
Initial ==
    [venue |-> [wallet |-> Wallet, pools |-> <<Blank,Blank>>, head |-> 0, receipts |-> <<>>,
                held |-> <<4004000,3003000>>, payout |-> <<501000,101000>>,
                sellBase |-> <<100000000,25000000>>, debt |-> <<0,0>>],
     reserve |-> 7, maker |-> 0, ledgers |-> <<1,2,3,4,5>>]
D == s.chain.memory.venue
A == IF D.pools[1].who = 1 THEN 1 ELSE 2
B == 3-A
Top == Fund(1,A,50*U)
Small == Fund(2,B,9*U)
Pool(d,id) == d.pools[id]
Occupied(d) ==
    (IF Pool(d,1).cash > 0 THEN 1 ELSE 0) + (IF Pool(d,2).cash > 0 THEN 1 ELSE 0)
Receipt(a,id) == [status |-> "ok", body |-> a, id |-> id]
No(code) == [status |-> code, body |-> Other, id |-> 0]
Match(d,a) ==
    LET rows == d.receipts
        hits == {i \in DOMAIN rows : rows[i].body.who = a.who /\ rows[i].body.key = a.key}
    IN IF hits = {} THEN No("missing") ELSE rows[CHOOSE i \in hits : TRUE]
\* Business refusals and exact replays precede journal admission. Successful
\* writes store immutable inputs and the actual assigned pool ID.
Venue(d,a) ==
    LET old == Match(d,a)
        w == a.who
        id == IF a.op = "create" THEN d.head+1 ELSE a.id
        n == a.amount
        take(v) == R!Accept([v EXCEPT !.receipts = Append(@,Receipt(a,id))])
    IN CASE a = Other -> R!Accept(d)
         [] old.status = "ok" /\ ~(Fault = "repeat" /\ a.op = "fund") ->
                R!Refuse(IF old.body = a \/ Fault = "terms" THEN old ELSE No("conflict"))
         [] a.op = "create" ->
                IF d.head = 2 THEN R!Refuse(No("cap"))
                ELSE take([d EXCEPT !.head = id,
                    !.pools[IF Fault = "reuse" THEN 1 ELSE id] =
                      [Blank EXCEPT !.who = w, !.name = a.name, !.isolated = a.isolated]])
         [] id \notin People -> R!Refuse(No("owner"))
         [] d.pools[id].who # w /\ Fault # "foreign" -> R!Refuse(No("owner"))
         [] n = 0 -> R!Refuse(No("amount"))
         [] a.op = "fund" ->
                LET free == d.wallet[w]
                IN IF n > free+(IF Fault = "holds" THEN d.held[w]+d.payout[w] ELSE 0)
                   THEN R!Refuse(No("balance"))
                   ELSE IF n < 10*U /\ (n # free \/ Fault = "all") /\ Fault # "floor"
                   THEN R!Refuse(No("floor"))
                   ELSE take([d EXCEPT !.wallet[w] = @-n,
                       !.pools[id].cash = @+n+(IF Fault = "credit" THEN 1 ELSE 0),
                       !.payout[w] = IF Fault = "payout" THEN 0 ELSE @])
         [] n > d.pools[id].cash -> R!Refuse(No("balance"))
         [] n = 1 /\ Fault = "dust" -> R!Refuse(No("floor"))
         [] OTHER -> take([d EXCEPT !.pools[id].cash = @-n,
                           !.wallet[IF Fault = "recipient" THEN 3-w ELSE w] = @+n])
Reduce(owner,d,a) ==
    CASE owner = "venue" -> Venue(d,a)
      [] owner = "reserve" -> R!Accept(d)
      [] OTHER -> R!Accept(IF a = Other \/ Fault = "maker" THEN d+1 ELSE d)

\* Reserve one complete pool return per nonzero pool, over and above the
\* existing safety reserve. All competing writers must respect this floor.
Allowed(c,a) ==
    LET d == c.memory.venue
        budget == Remaining(c)-Legacy-Occupied(d)
        delta == CASE a.id \notin People -> 0
                   [] a.op = "fund" /\ d.pools[a.id].cash = 0 -> 1
                   [] a.op = "return" /\ d.pools[a.id].cash = a.amount -> -1
                   [] OTHER -> 0
    IN (budget > delta /\ ~(Fault = "freeze" /\ a.op = "return")) \/ (Fault = "spend" /\ a = Other)
       \/ (Fault = "reserve" /\ a.op = "fund")
Begin == I!Receive(I!Entry(100),0)
Apply(c,a,ingress,trap) ==
    LET r == R!Dispatch(c,Owners,a,Reduce,Allowed(c,a),FALSE)
        n == IC!Commit(c,r.state,~trap \/ (Fault = "trap" /\ a.op = "fund")
                         \/ (Fault = "exitTrap" /\ a.op = "return"),TRUE)
        answer == CASE trap -> No("reject")
                    [] r.kind = "busy" -> No("busy")
                    [] r.kind = "refusal" -> r.reason
                    [] a = Other -> No("other")
                    [] OTHER -> Match(n.memory.venue,a)
        lost == I!Forget(I!Respond(I!Start(ingress,1),2,
                       IF trap THEN "rejected" ELSE "replied",answer))
    IN [chain |-> n, reply |-> answer,
        lost |-> lost, ok |-> R!Frame(c,Owners,a,r) /\ lost.status = "done" /\ I!Receive(lost,3) = lost]
\* Each probe is another signed ingress against this same committed prefix.
\* Require the entire memory and history unchanged on refusal or replay.
Unchanged(a,answer) ==
    LET x == Apply(s.chain,a,Begin,FALSE)
    IN x.ok /\ x.chain = s.chain /\ x.reply = answer
Exact(x,a,id) ==
    x.ok /\ x.reply = Receipt(a,id) /\ x.chain.history = Append(s.chain.history,a)
Intent(id) == [who |-> 1, key |-> 12, amount |-> 50*U, id |-> id, asset |-> "SOL", generation |-> 1]
Init ==
    s = [chain |-> R!Start(Initial), phase |-> "create", saved |-> Intent(0),
         request |-> I!Entry(100), sends |-> 0, opens |-> 0, switched |-> "none",
         stale |-> FALSE, view |-> No("missing"), current |-> 1, generation |-> 1,
         selected |-> "SOL", approved |-> "", late |-> FALSE, reviewed |-> 0, firstExit |-> 0, ok |-> TRUE]
Register(w) ==
    /\ s.phase = "create" /\ D.pools[1].who # w
    /\ LET a == Create(w)
           x == Apply(s.chain,a,Begin,FALSE)
       IN s' = [s EXCEPT !.chain = x.chain, !.ok = @ /\ Exact(x,a,D.head+1),
                !.phase = IF D.head=1 THEN "review" ELSE @]
Review ==
    /\ s.phase = "review"
    /\ s' = [s EXCEPT !.phase = "sent", !.request = Begin, !.sends = 1,
             !.saved = Intent(Match(D,Create(1)).id),
             !.ok = @ /\ Match(D,Create(1)) = Receipt(Create(1),A)
                      /\ Match(D,Create(2)) = Receipt(Create(2),B)
                      /\ Unchanged(Create(1),Receipt(Create(1),A))
                      /\ Unchanged(Create(2),Receipt(Create(2),B))
                      /\ Unchanged([Create(1) EXCEPT !.isolated = TRUE],No("conflict"))
                      /\ Unchanged([Create(1) EXCEPT !.name = "Other"],No("conflict"))]
\* The first read may resolve before the top-up arrives. It proves nothing.
Early ==
    /\ s.phase = "sent" /\ ~s.stale
    /\ s' = [s EXCEPT !.stale = TRUE, !.sends = IF Fault = "retry" THEN @+1 ELSE @]
TopUp ==
    /\ s.phase = "sent"
    /\ LET x == Apply(s.chain,Top,s.request,FALSE)
       IN s' = [s EXCEPT !.chain = x.chain, !.ok = @ /\ Exact(x,Top,A),
               !.phase = "missing", !.request = x.lost]
Trap ==
    /\ s.phase = "sent"
    /\ LET x == Apply(s.chain,Top,s.request,TRUE)
       IN s' = [s EXCEPT !.phase = "blocked", !.chain = x.chain,
               !.ok = @ /\ x.ok /\ x.reply = No("reject") /\ x.chain = s.chain,
               !.request = x.lost]
Switch(reason) ==
    /\ s.phase = "missing"
    /\ s' = [s EXCEPT !.phase = "away", !.switched = reason, !.generation = 2,
             !.current = IF reason = "owner" THEN 2 ELSE 1,
             !.selected = IF reason = "asset" THEN "BTC" ELSE "SOL",
             !.saved.id = IF reason = "cache" /\ Fault = "cache" THEN B ELSE @,
             !.view = IF reason = "owner" /\ Fault = "leak" THEN Receipt(Top,A) ELSE @,
             !.opens = IF reason = "asset" /\ Fault = "asset" THEN 1 ELSE 0]
ReturnToDesk ==
    /\ s.phase = "away"
    /\ s' = [s EXCEPT !.phase = "refresh", !.current = 1, !.generation = 3, !.selected = "SOL",
             !.sends = IF Fault = "restart" THEN @+1 ELSE @]
Lookup ==
    /\ s.phase \in {"refresh","missing"}
    /\ s' = [s EXCEPT !.phase = "funded", !.view = Match(D,Top),
             !.ok = @ /\ Unchanged(Top,Receipt(Top,A))]
Late ==
    /\ s.phase = "funded" /\ s.stale
    /\ s' = [s EXCEPT !.stale = FALSE, !.late = TRUE, !.view = IF Fault = "stale" THEN No("missing") ELSE @]
\* An explicit subsequent entry attempt is always refused. It cannot
\* borrow or refund, move an existing hold or repeat the earlier funding.
ConfirmOpen ==
    /\ s.phase = "funded" /\ ~s.stale
    /\ s.selected = s.saved.asset /\ s.current = s.saved.who /\ s.view.id = s.saved.id
    /\ s' = [s EXCEPT !.phase = "confirmed",
             !.approved = IF Fault = "symbol" /\ s.switched = "asset" THEN "BTC" ELSE s.selected,
             !.reviewed = IF Fault = "generation" THEN s.saved.generation ELSE s.generation]
EntryRefused ==
    /\ s.phase = "confirmed"
    /\ s' = [s EXCEPT !.phase = "refused", !.opens = 1,
             !.sends = IF Fault = "again" THEN @+1 ELSE @,
             !.ok = @ /\ Unchanged([Top EXCEPT !.amount = @-1],No("conflict"))
               /\ Unchanged([Top EXCEPT !.id = B],No("conflict"))
               /\ Unchanged([Top EXCEPT !.op = "return"],No("conflict"))
               /\ Unchanged(Fund(2,A,9*U),No("owner"))
               /\ Unchanged(Exit(2,A,1),No("owner"))
               /\ Unchanged([Top EXCEPT !.key = 15, !.amount = 0],No("amount"))
               /\ Unchanged([Top EXCEPT !.key = 15, !.amount = 10*U-1],No("floor"))
               /\ Unchanged([Top EXCEPT !.key = 15, !.amount = 200*U+1],No("balance"))
               /\ Unchanged(Exit(1,A,50*U+1),No("balance"))]
Partial == [Exit(1,A,50*U-1) EXCEPT !.key = 14]
Drain ==
    /\ s.phase = "refused"
    /\ LET x == Apply(s.chain,Partial,Begin,FALSE)
       IN s' = [s EXCEPT !.phase = "dust", !.chain = x.chain,
                !.ok = @ /\ Exact(x,Partial,A)]
BoFunds ==
    /\ s.phase = "refused"
    /\ LET x == Apply(s.chain,Small,Begin,FALSE)
       IN s' = [s EXCEPT !.phase = "both", !.chain = x.chain,
                !.ok = @ /\ Exact(x,Small,B)]
\* One more unrelated append fits. A second append cannot consume the
\* last reserved record. Even a single atom in a pool keeps that right.
Ordinary ==
    /\ s.phase = "dust"
    /\ LET x == Apply(s.chain,Other,Begin,FALSE)
       IN s' = [s EXCEPT !.phase = "one", !.chain = x.chain,
               !.ok = @ /\ x.ok /\ x.reply = No("other")
                 /\ x.chain.history = Append(s.chain.history,Other)
                 /\ Unchanged(Small,No("busy"))]
AtLimit ==
    /\ s.phase \in {"both","one"}
    /\ s' = [s EXCEPT !.phase = "exiting",
             !.ok = @ /\ Unchanged(Other,No("busy"))
                /\ Unchanged(Top,Receipt(Top,A))
                /\ Unchanged([Top EXCEPT !.key = 16],No("busy"))
                /\ (IF s.phase = "both" THEN Unchanged(Partial,No("busy"))
                    ELSE Unchanged(Partial,Receipt(Partial,A)))]
FullReturn(w) ==
    /\ s.phase = "exiting"
    /\ LET id == IF w = 1 THEN A ELSE B
           n == D.pools[id].cash
           a == Exit(w,id,n)
           x == Apply(s.chain,a,Begin,FALSE)
       IN /\ n > 0
          /\ s' = [s EXCEPT !.chain = x.chain, !.ok = @ /\ Exact(x,a,id),
                   !.firstExit = IF @ = 0 THEN w ELSE @,
                   !.phase = IF Occupied(D) = 1 THEN "returned" ELSE @]
Recover ==
    /\ s.phase = "returned"
    /\ s' = [s EXCEPT !.phase = "done",
             !.ok = @ /\ Unchanged(Other,No("busy"))
                  /\ (\A i \in DOMAIN D.receipts :
                      LET t == D.receipts[i]
                      IN Unchanged(t.body,t)
                         /\ Unchanged([t.body EXCEPT !.amount = @+1],No("conflict")))]
Next == (\E w \in People : Register(w) \/ FullReturn(w))
        \/ Review \/ Early \/ TopUp \/ Trap
        \/ (\E reason \in {"owner","asset","cache"} : Switch(reason))
        \/ ReturnToDesk \/ Lookup \/ Late \/ ConfirmOpen \/ EntryRefused
        \/ Drain \/ BoFunds \/ Ordinary \/ AtLimit \/ Recover \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Check exact owner accounting from the immutable history, independently
\* of Venue. A balanced transfer to the wrong user must also fail.
RECURSIVE Net(_, _)
Net(h,w) ==
    IF Len(h) = 0 THEN 0
    ELSE LET a == Head(h)
         IN Net(Tail(h),w) + (CASE a.who # w -> 0
                                 [] a.op = "fund" -> a.amount
                                 [] a.op = "return" -> -a.amount
                                 [] OTHER -> 0)
History ==
    LET rows == D.receipts
        h == s.chain.history
    IN /\ Len(rows) + s.chain.memory.maker = Len(h)
       /\ \A i \in DOMAIN rows :
            LET t == rows[i]
            IN /\ t.status = "ok" /\ t.id \in People /\ D.pools[t.id].who = t.body.who
               /\ t.body \in {h[j] : j \in DOMAIN h}
               /\ (\A j \in 1..(i-1) :
                     <<rows[j].body.who,rows[j].body.key>> # <<t.body.who,t.body.key>>)
       /\ \A w \in People :
            LET delta == Net(h,w)
            IN /\ D.wallet[w] >= 0 /\ D.wallet[w]+delta = Wallet[w]
               /\ (IF w = 1 THEN D.pools[A].cash ELSE D.pools[B].cash) = delta
\* From every reachable funded prefix a distinct authorized request
\* can release all cash. Check the entire image, including a trapped turn.
ReturnAvailable(id) ==
    LET v == D.pools[id]
        w == v.who
        n == v.cash
        a == [Exit(w,id,n) EXCEPT !.key = 17]
        x == Apply(s.chain,a,Begin,FALSE)
        rollback == Apply(s.chain,a,Begin,TRUE)
    IN n > 0 =>
        /\ Exact(x,a,id)
        /\ x.chain.memory = [s.chain.memory EXCEPT
             !.venue.wallet[w] = @+n,
             !.venue.pools[id].cash = 0,
             !.venue.receipts = Append(@,Receipt(a,id))]
        /\ rollback.ok /\ rollback.chain = s.chain /\ rollback.reply = No("reject")
PoolSafety ==
    /\ s.ok /\ s.opens \in 0..1 /\ s.sends \in 0..1
    /\ (s.phase \in {"create","review"} => s.sends = 0)
    /\ (s.sends = 1 => s.saved = Intent(A) /\ D.head = 2)
    /\ (s.request.status = "done" => I!Receive(s.request,3) = s.request)
    /\ (s.phase \in {"create","review","sent","blocked","away","refresh","missing"}
          => s.opens = 0 /\ s.view = No("missing"))
    /\ (s.phase \in {"funded","confirmed","refused","dust","both","one","exiting","returned","done"}
          => s.view = Receipt(Top,A) /\ s.current = 1 /\ s.sends = 1
              /\ s.generation = (IF s.switched = "none" THEN 1 ELSE 3))
    /\ (s.phase \in {"funded","confirmed","refused"} => D.wallet[1] = 200*U /\ D.pools[A].cash = 50*U)
    /\ (s.phase = "away" /\ s.switched = "asset" => s.selected = "BTC")
    /\ (s.phase = "funded" => s.opens = 0 /\ s.reviewed = 0)
    /\ (s.phase = "confirmed" \/ s.opens = 1 => s.reviewed = s.generation
                /\ s.approved = "SOL" /\ s.selected = s.approved /\ s.current = 1)
    /\ (s.phase = "blocked" => D.wallet = Wallet /\ Occupied(D) = 0)
    /\ (s.phase = "both" => D.wallet[2] = 0 /\ D.pools[B].cash = 9*U)
    /\ (s.phase \in {"dust","one"} => D.pools[A].cash = 1)
    /\ (s.phase \in {"returned","done"} => D.wallet = Wallet /\ Occupied(D) = 0)
    /\ Remaining(s.chain) >= Legacy+Occupied(D)
    /\ (s.phase \in {"exiting","returned","done"} => Remaining(s.chain) = Legacy+Occupied(D))
    /\ D.head \in 0..2
    /\ (D.head = 2 => D.pools[A].who = 1 /\ D.pools[B].who = 2)
    /\ (\A id \in People :
          LET p == D.pools[id] IN
          IF id > D.head THEN p = Blank
          ELSE p.cash >= 0 /\ p.who \in People /\ p.name = "Markets" /\ p.isolated = (p.who = 2))
    /\ D.held = Initial.venue.held /\ D.payout = Initial.venue.payout
    /\ D.sellBase = Initial.venue.sellBase /\ D.debt = Initial.venue.debt
    /\ s.chain.memory.reserve = Initial.reserve /\ s.chain.memory.ledgers = Initial.ledgers
    /\ (\A id \in People : ReturnAvailable(id))
    /\ History /\ R!Replays(Initial,Owners,Reduce,s.chain)

NeverRecovered == ~(s.phase = "funded" /\ s.switched = "none" /\ A=2)
NeverChangedOwner == ~(s.phase = "refused" /\ s.switched = "owner")
NeverChangedAsset == ~(s.phase = "refused" /\ s.switched = "asset")
NeverCacheMiss == ~(s.phase = "refused" /\ s.switched = "cache" /\ A=2)
NeverStale == ~(s.phase = "refused" /\ s.late /\ s.switched = "owner")
NeverTrap == ~(s.phase = "blocked")
NeverDust == ~(s.phase = "done" /\ s.chain.memory.maker = 1)
NeverAliceFirst == ~(s.phase = "done" /\ s.chain.memory.maker = 0 /\ s.firstExit = 1)
NeverBoFirst == ~(s.phase = "done" /\ s.chain.memory.maker = 0 /\ s.firstExit = 2)
=============================================================================
