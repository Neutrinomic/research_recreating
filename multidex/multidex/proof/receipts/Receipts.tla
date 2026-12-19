------------------------------ MODULE Receipts ------------------------------
EXTENDS Naturals, Sequences
R == INSTANCE Rechain
K == INSTANCE Recovery
I == INSTANCE ICIngress
CONSTANT Fault
VARIABLES chain, uncertain, restartAt, outcome, correct
vars == <<chain, uncertain, restartAt, outcome, correct>>

\* One season, two successive venue generations and the same client ID.
\* Only place requests carry a client key in this slice. A cancel targets
\* a generation-qualified alias after all timing restrictions have cleared.
People == {"alice", "bob"}
Owners == <<"venue">>
Empty(g) == [gen |-> g, rows |-> <<>>]
Initial == [venue |-> Empty(1)]
V == chain.memory.venue
Rows == V.rows
Key(g, who) ==
    [season |-> 1, generation |-> g, operation |-> "place",
     caller |-> IF Fault = "omit-owner" THEN "any" ELSE who, client |-> 7]
Payload(q) == [quantity |-> q, expires |-> 1]
Ack(g, id) == [generation |-> g, receipt |-> 100 + id, stagedId |-> id]
Find(m, key) ==
    LET matches == {i \in DOMAIN m.rows : m.rows[i].key = key}
    IN IF matches = {} THEN 0 ELSE CHOOSE i \in matches : TRUE
Lookup(g, who, client) ==
    LET i == Find(V, [Key(g, who) EXCEPT !.client = client])
    IN IF i = 0 THEN <<>> ELSE <<Rows[i].ack>>
Resolve(m, g, who, alias) ==
    LET matches == {i \in DOMAIN m.rows :
          /\ m.rows[i].owner = who
          /\ alias \in m.rows[i].aliases}
    IN IF matches = {} \/ m.gen # g THEN 0 ELSE CHOOSE i \in matches : TRUE
Query(g, who, alias) ==
    LET i == Resolve(V, g, who, alias)
    IN IF i = 0 THEN <<>> ELSE <<Rows[i]>>
Receipt(g, who, id) ==
    LET matches == {i \in DOMAIN Rows : Rows[i].owner = who /\
                     Rows[i].ack.generation = g /\ Rows[i].ack.receipt = id}
    IN IF matches = {} THEN <<>> ELSE <<Rows[CHOOSE i \in matches : TRUE]>>

Place(m, a) ==
    LET key == Key(a.gen, a.by)
        i == Find(m, key)
        saved == IF i = 0 THEN K!Open ELSE m.rows[i].decision
        req == Payload(a.arg)
        seen == K!Inspect(saved, req)
        result == K!Receive(saved, req, a.now, TRUE)
        id == Len(m.rows) + 1
        row == [owner |-> a.by, key |-> key, decision |-> result.row,
                ack |-> Ack(a.gen, id), aliases |-> {id}, version |-> 1,
                filled |-> 0, open |-> a.arg, cancelled |-> 0]
    IN IF a.gen # m.gen THEN R!Refuse("stale")
       ELSE IF seen.kind # "Unseen" THEN R!Refuse(seen.kind)
       ELSE IF ~result.apply THEN R!Refuse("expired")
       ELSE R!Accept([m EXCEPT !.rows = Append(@, row)])

Reduce(owner, m, a) ==
    CASE a.op = "place" -> Place(m, a)
      [] a.op = "reset" -> R!Accept(Empty(m.gen + 1))
      [] a.op = "release" ->
          R!Accept([m EXCEPT !.rows[a.arg] =
              [@ EXCEPT !.aliases = @ \cup {a.arg + 2}, !.version = @ + 1,
                        !.filled = 1, !.open = @ - 1]])
      [] a.op = "cancel" ->
          LET g == IF Fault = "bare-id" THEN m.gen ELSE a.gen
              i == Resolve(m, g, a.by, a.arg)
          IN IF i = 0 THEN R!Refuse("missing")
             ELSE IF m.rows[i].open = 0 THEN R!Refuse("closed")
             ELSE R!Accept([m EXCEPT !.rows[i] =
                 [@ EXCEPT !.version = @ + 1, !.cancelled = m.rows[i].open, !.open = 0]])

Cmd(op, g, who, arg, now) ==
    [op |-> op, gen |-> g, by |-> who, arg |-> arg, now |-> now]
Dispatch(c, a) == R!Dispatch(c, Owners, a, Reduce, TRUE, FALSE)
Submit(who, qty, now) ==
    LET d == Dispatch(chain, Cmd("place", V.gen, who, qty, now))
        m == d.state.memory.venue
        i == Find(m, Key(V.gen, who))
        success == d.kind = "commit" \/ d.reason = "Applied"
    IN [state |-> d.state,
        reply |-> IF success THEN <<m.rows[i].ack>> ELSE <<>>,
        reason |-> d.reason]

Init ==
    /\ chain = R!Start(Initial)
    /\ uncertain = FALSE /\ restartAt = 0 /\ outcome = "active" /\ correct = TRUE

\* A lost ingress result belongs to Alice's first placement. The client
\* retains her business key and payload across a separate ingress attempt.
Admit ==
    \E who \in People, qty \in {2, 3} :
      /\ \A i \in DOMAIN Rows : Rows[i].owner # who
      /\ LET result == Submit(who, qty, 0)
             active == I!Start(I!Receive(I!Entry(1), 0), 0)
             answer == I!Respond(active, 0, "replied", result.reply)
             observed == IF who = "alice" THEN I!Forget(answer) ELSE answer
         IN /\ chain' = result.state
            /\ uncertain' = (uncertain \/ observed.status = "done")
            /\ correct' = (result.reply = <<Ack(V.gen, Len(Rows) + 1)>>
                          /\ Len(chain'.history) = Len(chain.history) + 1)
      /\ UNCHANGED <<restartAt, outcome>>

\* Retry at the original payload deadline. A new placement would fail
\* validation here. A duplicate must return the original acknowledgement.
Retry ==
    \E i \in DOMAIN Rows, q \in {2, 3} :
      LET row == Rows[i]
          result == Submit(row.owner, q, 1)
          same == row.decision.request.quantity = q
      IN /\ chain' = result.state
         /\ correct' = (chain' = chain /\
                 IF same THEN result.reply = <<Ack(V.gen, i)>>
                 ELSE result.reply = <<>> /\ result.reason = "Conflict")
         /\ outcome' = IF ~same THEN "conflict"
                       ELSE IF uncertain /\ row.owner = "alice" /\ restartAt = 3 /\ Len(chain.history) = 3 /\ q = 2
                               /\ row.filled = 1 /\ row.cancelled > 0
                            THEN "recovered" ELSE "duplicate"
         /\ UNCHANGED <<uncertain, restartAt>>

Progress ==
    \E i \in DOMAIN Rows :
      /\ Rows[i].open > 0
      /\ LET row == Rows[i]
             a == IF row.filled = 0 THEN Cmd("release", V.gen, row.owner, i, 0)
                  ELSE Cmd("cancel", V.gen, row.owner, i, 0)
         IN chain' = Dispatch(chain, a).state
      /\ UNCHANGED <<uncertain, restartAt, outcome, correct>>

\* Reset after the first staged placement. The new book can allocate
\* numeric ID 1 to the same principal in the same season.
Reset ==
    /\ V.gen = 1 /\ Len(Rows) = 1 /\ Rows[1].owner = "alice"
    /\ Rows[1].version = 1 /\ Rows[1].open = 2
    /\ chain' = Dispatch(chain, Cmd("reset", 1, "admin", 0, 0)).state
    /\ uncertain' = FALSE /\ restartAt' = 0
    /\ UNCHANGED <<outcome, correct>>

\* Reconstruct from the durable action log without retaining the live index.
RECURSIVE Rebuild(_)
Rebuild(n) ==
    IF n = 0 THEN R!Start(Initial)
    ELSE Dispatch(Rebuild(n - 1), chain.history[n]).state
Restart ==
    /\ restartAt = 0 /\ uncertain
    /\ chain' = Rebuild(Len(chain.history))
    /\ correct' = (chain' = chain)
    /\ restartAt' = Len(chain.history)
    /\ UNCHANGED <<uncertain, outcome>>

StaleCancel ==
    /\ V.gen = 2 /\ restartAt > 0 /\ Len(Rows) >= 1
    /\ Rows[1].owner = "alice" /\ Rows[1].open > 0
    /\ LET d == Dispatch(chain, Cmd("cancel", 1, "alice", 1, 0))
       IN /\ chain' = d.state
          /\ correct' = (chain' = chain /\ d.reason = "missing")
    /\ outcome' = "stale"
    /\ UNCHANGED <<uncertain, restartAt>>

Next == IF outcome = "active" THEN Admit \/ Progress \/ Retry \/ Reset \/ Restart \/ StaleCancel
        ELSE UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Independent expectations use committed placement order and the latest
\* generation boundary. The checker never consults Find to choose an owner.
Current == SelectSeq(chain.history, LAMBDA a : a.gen = V.gen)
Placed == SelectSeq(Current, LAMBDA a : a.op = "place")
ValidRow(i) ==
    LET r == Rows[i]
        q == Placed[i].arg
        released == \E j \in DOMAIN Current :
                     Current[j].op = "release" /\ Current[j].arg = i
        cancelled == \E j \in DOMAIN Current :
                     Current[j].op = "cancel" /\ Current[j].arg = i
    IN /\ r.ack = Ack(V.gen, i) /\ r.owner = Placed[i].by
       /\ r.decision = K!Decision(Payload(q), "Applied")
       /\ r.filled = (IF released THEN 1 ELSE 0)
       /\ r.cancelled = (IF cancelled THEN q - r.filled ELSE 0)
       /\ q = r.open + r.filled + r.cancelled
       /\ r.version = 1 + r.filled + (IF cancelled THEN 1 ELSE 0)
       /\ r.aliases = (IF released THEN {i, i + 2} ELSE {i})
       /\ \A who \in People, g \in {1, 2} :
            Receipt(g, who, 100 + i) =
              (IF g = V.gen /\ who = Placed[i].by THEN <<r>> ELSE <<>>)
       /\ \A who \in People, g \in {1, 2}, alias \in {i, i + 2} :
            Query(g, who, alias) =
              (IF g = V.gen /\ who = Placed[i].by /\ (alias = i \/ released)
               THEN <<r>> ELSE <<>>)
DurableReceipts ==
    /\ correct
    /\ V.gen = 1 + Len(SelectSeq(chain.history, LAMBDA a : a.op = "reset"))
    /\ Len(Rows) = Len(Placed)
    /\ \A i \in DOMAIN Rows : ValidRow(i)
    /\ \A who \in People, g \in {1, 2}, client \in {7, 8} :
         LET matches == {i \in DOMAIN Placed :
                           Placed[i].by = who /\ g = V.gen /\ client = 7}
         IN Lookup(g, who, client) =
              (IF matches = {} THEN <<>> ELSE <<Ack(g, CHOOSE i \in matches : TRUE)>>)
    /\ \A who \in People :
         /\ Query(V.gen, who, 5) = <<>>
         /\ Receipt(V.gen, who, 105) = <<>>
    /\ V.gen = 2 =>
         LET old == Dispatch(chain, Cmd("place", 1, "alice", 2, 0))
         IN old.state = chain /\ old.reason = "stale"
    /\ R!Replays(Initial, Owners, Reduce, chain)

NeverSharedId == Len(Rows) < 2
NeverRecovered == outcome # "recovered"
NeverConflict == outcome # "conflict"
NeverStaleCancel == outcome # "stale"
=============================================================================
