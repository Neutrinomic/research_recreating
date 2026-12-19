----------------------------- MODULE PoolClosure -----------------------------
EXTENDS Integers, Sequences
IC == INSTANCE ICRules
I == INSTANCE ICIngress
R == INSTANCE Rechain
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* Two funded, debt-free pools. Bo has already used the same key.
Owners == <<"venue","reserve","maker">>
U == 1000000
Action(w,k,op,id,n) == [who |-> w,key |-> k,op |-> op,id |-> id,amount |-> n]
Fund == Action(1,12,2,7,50*U)
Close == Action(1,12,4,0,0)
Bo == Action(2,12,2,8,9*U)
Exit(w,n) == Action(w,13,3,6+w,n)
No(code) == [status |-> code,body |-> Action(0,0,0,0,0)]
Ok(a) == [status |-> "ok",body |-> a]
Empty == No("missing")
Initial(q) ==
    [venue |-> [wallet |-> <<200*U,0>>, cash |-> <<50*U,9*U>>, held |-> <<4004000,3003000>>,
                locked |-> <<501000,101000>>, receipts |-> <<Ok(Bo)>>, closed |-> <<q,0>>],
     reserve |-> 7, maker |-> 0, ledgers |-> <<1,2,3,4,5>>]
D == s.chain.memory.venue
Find(d,a) ==
    LET rows == d.receipts
        hits == {i \in DOMAIN rows : rows[i].body.key = a.key
                   /\ rows[i].body.who = a.who}
    IN IF hits = {} THEN Empty ELSE rows[CHOOSE i \in hits : TRUE]
Prior == Find(D,Fund)
Venue(d,a) ==
    LET old == Find(d,a)
        w == a.who
        take(v) == R!Accept([v EXCEPT !.receipts = Append(@,Ok(a))])
        bypass == (Fault = "late" /\ old = Ok(Close) /\ a = Fund)
               \/ (Fault = "repeat" /\ old = Ok(Close) /\ a = Close)
    IN IF old # Empty /\ ~bypass
       THEN R!Refuse(IF old = Ok(a) \/ (a.op = 4 /\ ~(a = Close /\ Fault = "report")) \/ Fault = "terms"
                     THEN old ELSE No("conflict"))
       ELSE IF a.op = 4
       THEN IF d.closed[w] >= 128 /\ Fault # "quota" THEN R!Refuse(No("cap"))
            ELSE take([d EXCEPT !.closed[w] = @+1,
                 !.held[w] = IF Fault = "holds" THEN 0 ELSE @,
                 !.locked[w] = IF Fault = "lock" THEN 0 ELSE @,
                 !.wallet[w] = IF Fault = "fee" THEN @-1 ELSE @])
       ELSE IF a = Fund THEN take([d EXCEPT !.wallet[w] = @-a.amount, !.cash[w] = @+a.amount])
       ELSE IF a = Exit(w,d.cash[w]) THEN take([d EXCEPT !.cash[w] = 0, !.wallet[w] = @+a.amount])
       ELSE R!Refuse(No("unsupported"))
Reduce(owner,d,a) ==
    CASE owner = "venue" -> Venue(d,a)
      [] owner = "maker" /\ a = Close /\ Fault = "maker" -> R!Accept(d+1)
      [] OTHER -> R!Accept(d)

\* Reserve one complete return per funded pool above the 1024 protected records.
Rights(d) == (IF d.cash[1]>0 THEN 1 ELSE 0)+(IF d.cash[2]>0 THEN 1 ELSE 0)
Remaining(c) == 1024+2+s.room-Len(c.history)
Allowed(c,a) ==
    LET d == c.memory.venue
        budget == Remaining(c)-1024-Rights(d)
    IN budget > 0 \/ (a.op = 3 /\ d.cash[a.who] = a.amount /\ ~(Fault = "freeze" /\ Find(d,Close) = Ok(Close)))
       \/ (a = Close /\ Fault = "spend")
Begin == I!Receive(I!Entry(100),0)
Apply(c,a,trap) ==
    LET r == R!Dispatch(c,Owners,a,Reduce,Allowed(c,a),FALSE)
        n == IC!Commit(c,r.state,~trap \/ (Fault = "trap" /\ a = Close),TRUE)
        answer == IF trap THEN No("reject")
                  ELSE IF r.kind = "busy" THEN No("busy")
                  ELSE IF r.kind = "refusal" THEN r.reason
                  ELSE Find(n.memory.venue,a)
        lost == I!Forget(I!Respond(I!Start(Begin,1),2,
                       IF trap THEN "rejected" ELSE "replied",answer))
    IN [chain |-> n, reply |-> answer,
        ok |-> R!Frame(c,Owners,a,r) /\ lost.status = "done" /\ I!Receive(lost,3) = lost]
Check(x,a,answer,write) ==
    x.ok /\ x.reply = answer /\
      (IF write THEN x.chain.history = Append(s.chain.history,a) ELSE x.chain = s.chain)
Replay(a,answer) == Check(Apply(s.chain,a,FALSE),a,answer,FALSE)
Init ==
    \E q \in {126,127,128}, room \in {0,1,2} :
      s = [q |-> q,room |-> room,chain |-> R!Start(Initial(q)), original |-> "pending",
           phase |-> "waiting", seen |-> Empty, marker |-> Fund, consent |-> FALSE,
           arrived |-> "none", sent |-> 0, attempts |-> 1, close |-> "none", ok |-> TRUE]

\* Induction may never happen. The original signed instruction can execute
\* at any point in the review, even after the closure was observed.
Expired ==
    /\ s.original = "pending"
    /\ s' = [s EXCEPT !.original = "expired",
              !.ok = @ /\ I!Receive(I!Entry(100),101).status = "absent"]
Deliver(trap) ==
    /\ s.original = "pending"
    /\ LET x == Apply(s.chain,Fund,trap)
           expected == IF trap THEN No("reject")
                       ELSE IF Prior = Ok(Close) THEN No("conflict")
                       ELSE IF s.room = 0 THEN No("busy")
                       ELSE Ok(Fund)
       IN s' = [s EXCEPT !.chain = x.chain, !.original = expected.status, !.arrived = s.phase,
                 !.ok = @ /\ Check(x,Fund,expected,expected = Ok(Fund))]
Lookup ==
    /\ s.phase = "waiting"
    /\ s' = [s EXCEPT !.phase = IF Prior = Empty THEN "review" ELSE "known",
             !.seen = IF Fault = "owner" THEN Find(D,Bo) ELSE Prior,
             !.attempts = IF Prior = Empty /\ Fault = "retry" THEN @+1 ELSE @]
Approve ==
    /\ s.phase = "review"
    /\ s' = [s EXCEPT !.phase = "approved", !.consent = TRUE]
Seal(trap) ==
    /\ s.phase = "approved" \/ (s.phase = "review" /\ Fault = "automatic")
    /\ LET x == Apply(s.chain,Close,trap)
           expected == IF trap THEN No("reject")
                       ELSE IF Prior # Empty THEN Prior
                       ELSE IF s.q = 128 THEN No("cap")
                       ELSE IF s.room = 0 THEN No("busy")
                       ELSE Ok(Close)
       IN s' = [s EXCEPT !.chain = x.chain, !.phase = "unknown", !.sent = @+1,
                !.marker = IF Fault = "forget" THEN Close ELSE @,
                !.close = expected.status, !.ok = @ /\ Check(x,Close,expected,expected = Ok(Close))]
Resolve ==
    /\ s.phase = "unknown"
    /\ s' = [s EXCEPT !.seen = IF Prior = Empty /\ Fault = "guess" THEN Ok(Close) ELSE Prior,
             !.phase = IF Prior = Empty THEN "unresolved" ELSE "known"]
Refresh ==
    /\ s.phase = "unresolved" /\ Prior # Empty
    /\ s' = [s EXCEPT !.seen = Prior, !.phase = "known"]
\* The earlier negative read cannot replace the final receipt.
LateRead ==
    /\ s.phase = "known" /\ s.sent = 1
    /\ s' = [s EXCEPT !.phase = "final", !.seen = IF Fault = "stale" THEN Empty ELSE @]
Next == Expired \/ (\E t \in BOOLEAN : Deliver(t) \/ Seal(t))
        \/ Lookup \/ Approve \/ Resolve \/ Refresh \/ LateRead \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* From every committed prefix, actually dispatch both full returns with
\* distinct new keys. Neither may alter the old receipts or a hold.
Returns(w) ==
    LET b == 3-w
        a == Exit(w,D.cash[w])
        e == Exit(b,D.cash[b])
        x == Apply(s.chain,a,FALSE)
        y == Apply(x.chain,e,FALSE)
        n == y.chain.memory.venue
    IN /\ Check(x,a,Ok(a),TRUE) /\ y.ok /\ y.reply = Ok(e)
       /\ x.chain.memory.venue = [D EXCEPT !.cash[w] = 0, !.wallet[w] = @+D.cash[w],
                                         !.receipts = Append(@,Ok(a))]
       /\ Remaining(x.chain) >= 1024+1
       /\ y.chain.history = Append(x.chain.history,e)
       /\ Remaining(y.chain) >= 1024
       /\ n = [D EXCEPT !.cash = <<0,0>>, !.wallet = <<250*U,9*U>>,
                 !.receipts = Append(Append(@,Ok(a)),Ok(e))]
       /\ R!Replays(Initial(s.q),Owners,Reduce,y.chain)
PoolClosureSafety ==
    LET old == Initial(s.q)
        funded == Prior = Ok(Fund)
        closed == Prior = Ok(Close)
    IN /\ s.ok /\ s.attempts = 1 /\ s.marker = Fund /\ s.sent <= 1
       /\ (s.sent = 1 => s.consent)
       /\ (s.seen # Empty => s.seen = Prior)
       /\ (s.phase \in {"known","final"} => s.seen = Prior /\ Prior # Empty)
       /\ (closed => s.consent /\ s.sent = 1 /\ s.q < 128)
       /\ (funded <=> s.original = "ok")
       /\ Prior \in {Empty,Ok(Fund),Ok(Close)}
       /\ Find(D,Bo) = Ok(Bo) /\ Replay([Close EXCEPT !.who = 2],Ok(Bo))
       /\ D = [old.venue EXCEPT
             !.wallet[1] = IF funded THEN 150*U ELSE @,
             !.cash[1] = IF funded THEN 100*U ELSE @,
             !.closed[1] = IF closed THEN @+1 ELSE @,
             !.receipts = IF Prior = Empty THEN @ ELSE Append(@,Prior)]
       /\ s.chain.memory = [old EXCEPT !.venue = D]
       /\ s.chain.history = (IF Prior = Empty THEN <<>> ELSE <<Prior.body>>)
       /\ R!Replays(old,Owners,Reduce,s.chain)
       /\ Remaining(s.chain) >= 1024+Rights(D)
       /\ (Prior # Empty => Replay(Close,Prior)
              /\ Replay(Action(1,12,1,0,0),No("conflict"))
              /\ Replay(Action(1,12,3,7,D.cash[1]),No("conflict"))
              /\ Replay([Fund EXCEPT !.amount = @-1],No("conflict"))
              /\ Replay(Fund,IF funded THEN Prior ELSE No("conflict")))
       /\ Returns(1) /\ Returns(2)
NeverUndelivered == ~(s.original = "expired" /\ s.seen = Ok(Close))
NeverLate == ~(s.original = "conflict" /\ s.arrived = "final" /\ s.room = 2 /\ s.seen = Ok(Close))
NeverOriginal == ~(s.sent = 1 /\ s.seen = Ok(Fund) /\ s.close = "ok" /\ s.q = 128 /\ s.room = 1)
NeverTrap == ~(s.close = "reject" /\ s.phase = "unresolved" /\ s.q = 127 /\ s.room = 1)
NeverDelayedRecovery == ~(s.close = "reject" /\ s.arrived = "unknown" /\ s.seen = Ok(Fund))
NeverSecondRead == ~(s.close = "reject" /\ s.arrived = "unresolved" /\ s.seen = Ok(Fund))
NeverQuota == ~(s.close = "cap" /\ s.phase = "unresolved" /\ s.room = 1)
NeverReserved == ~(s.close = "busy" /\ s.phase = "unresolved")
NeverFundTrap == ~(s.original = "reject" /\ s.seen = Ok(Close))
===============================================================================
