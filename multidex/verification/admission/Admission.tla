------------------------------ MODULE Admission ------------------------------
EXTENDS Naturals, Sequences
IC == INSTANCE ICRules
I == INSTANCE ICIngress
R == INSTANCE Rechain
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* D-06 proposal. One ordinary bid, one non-trading seal of the same key.
\* Each party is authenticated. The installation and the ledger set are fixed.
Bid == [key |-> 135, asset |-> 1, side |-> 0, amount |-> 100000000, price |-> 1000000000,
        kind |-> 0, deadline |-> 0]
Changed == {[Bid EXCEPT !.asset = 2], [Bid EXCEPT !.side = 1],
            [Bid EXCEPT !.amount = @+1], [Bid EXCEPT !.price = @-1],
            [Bid EXCEPT !.kind = 3], [Bid EXCEPT !.deadline = 10]}
Order(op,who,q) == [op |-> op, owner |-> who, terms |-> q]
P == Order("place","alice",Bid)
S == Order("seal","alice",Bid)
V == Order("vacate","bo",[Bid EXCEPT !.key = 129])
Ticket(who,q,kind,id) == [owner |-> who, terms |-> q, status |-> kind, id |-> id]
Reply(k) == Ticket("",Bid,k,0)
Missing == Reply("absent")
Live == Ticket("alice",Bid,"open",257)
Sealed == Ticket("alice",Bid,"sealed",0)
Bo == Ticket("bo",Bid,"open",135)
Hold == 10010000
Owners == <<"venue","reserve","maker">>
Initial ==
    [venue |-> [alice |-> Missing, bo |-> Bo, slots |-> 128, vacated |-> FALSE,
               free |-> 1999000000, held |-> 0, locked |-> 1000000,
               boFree |-> 718720000, boHeld |-> 128*Hold],
     reserve |-> 9, maker |-> 0, ledgers |-> <<1,2,3,4,5>>]

\* Refusals, conflicts and exact replays consume no record. Check all
\* ordinary terms and the terminal key before current capacity.
Venue(d,a) ==
    LET who == IF Fault = "foreign" THEN "alice" ELSE a.owner
        old == d[who]
        place == a.op = "place"
        existing == old # Missing
          /\ ~(Fault = "reopen" /\ old = Sealed /\ place)
          /\ ~(Fault = "cancel" /\ old = Live /\ ~place)
          /\ ~(Fault = "duplicate" /\ old = Sealed /\ ~place)
    IN CASE a.op = "vacate" ->
               R!Accept([d EXCEPT !.slots = @-1, !.vacated = TRUE,
                         !.boFree = @+Hold, !.boHeld = @-Hold])
         [] existing ->
               R!Refuse(IF old.terms = a.terms \/ Fault = "payload" THEN old ELSE Reply("conflict"))
         [] d.slots = 128 /\ (place \/ Fault = "slot") -> R!Refuse(Reply("full"))
         [] place ->
               R!Accept([d EXCEPT ![who] = Ticket(who,a.terms,"open",257), !.slots = @+1,
                         !.free = @-Hold, !.held = IF Fault = "hold" THEN @ ELSE @+Hold])
         [] OTHER ->
               R!Accept([d EXCEPT ![who] = Ticket(who,a.terms,"sealed",0),
                         !.locked = IF Fault = "lock" THEN 0 ELSE @])
Reduce(owner,d,a) ==
    CASE owner = "venue" -> Venue(d,a)
      [] owner = "reserve" -> R!Accept(d)
      [] OTHER -> R!Accept(IF Fault = "rearm" /\ a.op = "seal" THEN d+1 ELSE d)

\* Failures during journal admission or after staging must leave the entire
\* old image. The seal has no outbound call and consumes no working slot.
Apply(c,a,mode) ==
    LET r == R!Dispatch(c,Owners,a,Reduce,mode # "busy" \/ Fault = "journal",FALSE)
        n == IC!Commit(c,r.state,mode # "trap" \/ Fault = "trap",TRUE)
        answer == CASE mode = "trap" -> Reply("reject")
                    [] r.kind = "busy" -> Reply("busy")
                    [] r.kind = "refusal" -> r.reason
                    [] a.op = "vacate" -> Reply("vacated")
                    [] OTHER -> n.memory.venue[a.owner]
    IN [chain |-> n, reply |-> answer, frame |-> R!Frame(c,Owners,a,r)]

\* Independent contract for the finite transitions. No response payload is
\* needed for this check, even when the subnet has forgotten that payload.
Exact(c,a,mode,x) ==
    LET before == c.memory.venue
        recorded == before[a.owner]
        answer == CASE a = V -> Reply("vacated")
                    [] recorded # Missing ->
                         IF a.terms = recorded.terms THEN recorded ELSE Reply("conflict")
                    [] mode = "trap" -> Reply("reject")
                    [] mode = "busy" -> Reply("busy")
                    [] a = S -> Sealed
                    [] before.vacated -> Live
                    [] OTHER -> Reply("full")
        change == a = V \/ (recorded = Missing /\ answer \in {Live,Sealed})
    IN /\ x.frame /\ x.reply = answer
       /\ IF change THEN x.chain.history = Append(c.history,a)
                         /\ (a = V \/ x.chain.memory.venue.alice = answer)
                    ELSE x.chain = c

\* A distinct authenticated ingress ID for each new request. An application
\* key is not an ingress ID. Forgetting the payload never revokes a commit.
Begin == I!Receive(I!Entry(100),0)
Lost(request,outcome) ==
    I!Forget(I!Respond(I!Start(request,1),2,
                       IF outcome = Reply("reject") THEN "rejected" ELSE "replied",outcome))
D == s.chain.memory.venue
Init ==
    s = [chain |-> R!Start(Initial), place |-> Begin, seal |-> I!Entry(100),
         saved |-> Bid, sends |-> 1, authorizations |-> 0, seals |-> 0,
         result |-> "pending", peer |-> "none", failed |-> "none",
         stale |-> "none", restarted |-> FALSE, checked |-> 0, afterFull |-> FALSE,
         pending |-> TRUE, review |-> FALSE, view |-> Missing, tested |-> FALSE, ok |-> TRUE]

\* A prior read can be captured before the delayed placement runs or
\* after a lost full-book refusal. Its delivery is independent of restart.
Capture ==
    /\ s.stale = "none" /\ D.alice = Missing
    /\ s' = [s EXCEPT !.stale = "waiting"]
Restart ==
    /\ s.stale = "waiting" /\ ~s.restarted
    /\ s' = [s EXCEPT !.restarted = TRUE, !.afterFull = s.result = "full" /\ D.vacated,
             !.saved = IF Fault = "key" THEN [Bid EXCEPT !.key = 8] ELSE @,
             !.sends = IF Fault = "auto" THEN @+1 ELSE @]
OldRead ==
    /\ s.restarted /\ s.stale = "waiting"
    /\ s' = [s EXCEPT !.stale = IF s.pending THEN "early" ELSE "late",
             !.view = IF Fault = "stale" THEN Missing ELSE @]
Lookup ==
    /\ s.restarted /\ s.pending /\ (s.checked < 2+s.seals \/ D.alice # Missing)
    /\ s' = [s EXCEPT !.checked = @+1, !.view = D.alice,
             !.pending = D.alice = Missing /\ Fault # "empty",
             !.review = D.alice = Missing,
             !.seal = IF Fault = "consent" /\ D.alice = Missing THEN Begin ELSE @,
             !.sends = IF Fault = "resend" /\ D.vacated THEN @+1 ELSE @]

\* One explicit confirmation, plus at most one explicit retry after a
\* rejected or busy seal. Neither is permission to place another order.
Authorize ==
    /\ s.pending /\ s.review /\ s.seal.status # "received" /\ s.seals < 2
    /\ s' = [s EXCEPT !.seal = Begin, !.authorizations = @+1, !.review = FALSE]
SealTurn(mode) ==
    /\ s.seal.status = "received"
    /\ mode = "ok" \/ (D.alice = Missing /\ s.seals = 0)
    /\ LET x == Apply(s.chain,S,mode)
       IN s' = [s EXCEPT !.chain = x.chain, !.seal = Lost(@,x.reply), !.seals = @+1,
                !.failed = IF mode = "ok" THEN @ ELSE mode, !.review = FALSE,
                !.pending = IF Fault = "loss" THEN FALSE ELSE @,
                !.ok = @ /\ Exact(s.chain,S,mode,x)]
Seal == SealTurn("ok")
Trap == SealTurn("trap")
Busy == SealTurn("busy")
Place ==
    /\ s.place.status = "received"
    /\ LET x == Apply(s.chain,P,"ok")
       IN s' = [s EXCEPT !.chain = x.chain, !.result = x.reply.status,
                !.place = Lost(@,x.reply), !.ok = @ /\ Exact(s.chain,P,"ok",x)]
Vacate ==
    /\ ~D.vacated
    /\ LET x == Apply(s.chain,V,"ok")
       IN s' = [s EXCEPT !.chain = x.chain, !.ok = @ /\ Exact(s.chain,V,"ok",x)]

\* Optional independently signed second submission, outside the desk.
\* It can win after an unrecorded refusal and before a seal commits.
Peer ==
    /\ s.peer = "none" /\ s.result = "full" /\ D.vacated
    /\ LET x == Apply(s.chain,P,"ok")
       IN s' = [s EXCEPT !.chain = x.chain, !.peer = x.reply.status,
                !.ok = @ /\ Exact(s.chain,P,"ok",x) /\ Lost(Begin,x.reply).status = "done"]

\* Exercise both caller scopes at the same numeric key, two operations,
\* and every changed field under separate application deliveries.
Probe ==
    /\ ~s.tested /\ D.vacated /\ D.alice # Missing
    /\ LET qset == Changed \cup {Bid}
           acts == {Order(op,who,q) : op \in {"place","seal"}, who \in {"alice","bo"}, q \in qset}
           checked(a) ==
               LET x == Apply(s.chain,a,"ok")
               IN Exact(s.chain,a,"ok",x) /\ x.chain = s.chain
       IN s' = [s EXCEPT !.tested = TRUE, !.ok = @ /\ (\A a \in acts : checked(a))]
Next == Capture \/ Restart \/ OldRead \/ Lookup \/ Authorize \/ Seal \/ Trap \/ Busy
        \/ Place \/ Vacate \/ Peer \/ Probe \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

AdmissionSafety ==
    /\ s.ok /\ s.saved = Bid /\ s.sends = 1
    /\ s.seals + (IF s.seal.status = "received" THEN 1 ELSE 0) = s.authorizations
    /\ s.authorizations <= 2 /\ s.authorizations <= s.checked
    /\ s.pending = (s.view = Missing)
    /\ (~s.pending => s.view = D.alice /\ D.alice \in {Live,Sealed})
    /\ (s.place.status = "done" => I!Receive(s.place,3) = s.place)
    /\ (s.seal.status = "done" => I!Receive(s.seal,3) = s.seal)
    /\ D.alice \in {Missing,Live,Sealed} /\ D.bo = Bo
    /\ D.slots = 128 - (IF D.vacated THEN 1 ELSE 0) + (IF D.alice = Live THEN 1 ELSE 0)
    /\ D.slots <= 128 /\ D.held = (IF D.alice = Live THEN Hold ELSE 0)
    /\ D.locked = 1000000 /\ D.free+D.held+D.locked = 2000000000
    /\ D.boHeld = (IF D.vacated THEN 127 ELSE 128)*Hold /\ D.boFree+D.boHeld = 2000000000
    /\ s.chain.memory.ledgers = Initial.ledgers /\ s.chain.memory.reserve = 9 /\ s.chain.memory.maker = 0
    /\ Len(s.chain.history) = (IF D.vacated THEN 1 ELSE 0) + (IF D.alice = Missing THEN 0 ELSE 1)
    /\ R!Replays(Initial,Owners,Reduce,s.chain)

Recovered == s.stale = "late" /\ s.tested /\ ~s.pending /\ s.seal.status = "done"
NeverMissing == ~(s.afterFull /\ D.vacated /\ s.checked = 2 /\ s.pending /\ D.alice = Missing)
NeverFullSeal == ~(s.result = "full" /\ ~D.vacated /\ s.view = Sealed)
NeverSealed == ~(Recovered /\ s.afterFull /\ s.checked = 3 /\ s.peer = "sealed" /\ s.view = Sealed)
NeverDelayed == ~(Recovered /\ s.result = "sealed" /\ s.view = Sealed)
NeverWon == ~(Recovered /\ s.failed = "none" /\ s.result = "open" /\ s.view = Live)
NeverPeer == ~(Recovered /\ s.failed = "none" /\ s.result = "full" /\ s.peer = "open" /\ s.view = Live)
NeverLost == ~(D.alice = Sealed /\ s.seal.status = "done" /\ s.pending)
NeverNoSeal == ~(s.result = "open" /\ s.view = Live /\ s.authorizations = 0)
NeverTrapRetry == ~(Recovered /\ s.failed = "trap" /\ s.seals = 2 /\ s.view = Sealed)
NeverBusyRetry == ~(Recovered /\ s.failed = "busy" /\ s.seals = 2 /\ s.view = Sealed)
=============================================================================
