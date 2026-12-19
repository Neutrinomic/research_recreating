---- MODULE SettlementOps ----
EXTENDS Naturals, Sequences, FiniteSets
LOCAL R == INSTANCE Rechain
LOCAL IC == INSTANCE ICRules

\* Start after authentication, with a pending 3-unit pull for owner 1
\* and a 5-unit payment plus 1 fee locked for owner 2. One ledger, one
\* transfer per owner. Both callers chose key 7. Block zero is valid.
People == {1, 2}
Blocks == {0, 1}
Owners == <<"venue">>
Empty == [venue |-> [p \in People |->
    [stage |-> "Sent", block |-> 0, free |-> 0, locked |-> IF p = 2 THEN 6 ELSE 0]]]
Proofs == [who : People, key : {7}, block : Blocks]
Initial(view) ==
    {[chain |-> R!Start(Empty), inputs |-> inputs, accepted |-> {}] :
         inputs \in [DOMAIN view.runs -> Proofs]}

\* Include conflicting inputs so the owner must also defend against stale
\* evidence. This abstraction checks local posting, not ledger authenticity.
Consumed(rows, b) == \E p \in People : rows[p].stage = "Posted" /\ rows[p].block = b
Reduce(k, old, a) ==
    LET p == a.who
        row == old[p]
    IN CASE k # "venue" \/ a.key # 7 -> R!Refuse("WrongKey")
         [] a.kind = "Unknown" ->
                IF row.stage # "Sent" THEN R!Refuse("Stale")
                ELSE R!Accept([old EXCEPT ![p].stage = "Unknown"])
         [] row.stage = "Posted" -> R!Refuse("Closed")
         [] Consumed(old, a.block) -> R!Refuse("UsedBlock")
         [] OTHER ->
                R!Accept([old EXCEPT ![p].stage = "Posted", ![p].block = a.block,
                                     ![p].free = @ + (IF p = 1 THEN 3 ELSE 0),
                                     ![p].locked = 0])

Post(proof) == [kind |-> "Post", who |-> proof.who, key |-> proof.key, block |-> proof.block]
Unknown(p) == [kind |-> "Unknown", who |-> p, key |-> 7, block |-> 0]
Dispatch(o, a, room) == R!Dispatch(o.chain, Owners, a, Reduce, room, FALSE)

\* A delayed send result may mark a pending transfer uncertain before the
\* scheduler posts it. A later unknown result cannot reopen a settled row.
Interleave(o, view) ==
    {[o EXCEPT !.chain = Dispatch(o, Unknown(p), TRUE).state] : p \in People}

Advance(o, before, after) ==
    IF after.kind # "Local" \/ after.name # "Post" THEN {o}
    ELSE LET e == after.execution
             proof == o.inputs[e]
             row == o.chain.memory.venue[proof.who]
             same == row.stage = "Posted" /\ row.block = proof.block
             result == Dispatch(o, Post(proof), TRUE)
             posted == [o EXCEPT !.chain = result.state]
         IN CASE after.event = "Accept" ->
                    \* The graph permits every label. Only a commit or exact
                    \* replay can produce an application acknowledgement.
                    IF result.kind = "commit" \/ same
                    THEN {[posted EXCEPT !.accepted = @ \cup {e}]}
                    ELSE {posted}
              [] after.event = "Refuse" ->
                    {[o EXCEPT !.chain = Dispatch(o, Post(proof), FALSE).state]}
              [] after.event = "Trap" -> {IC!Commit(o, posted, FALSE, TRUE)}
              [] after.event = "StorageLimit" -> {o, posted}
              [] OTHER -> {o}

Posted(o) == {i \in DOMAIN o.chain.history : o.chain.history[i].kind = "Post"}
Safe(o) ==
    LET rows == o.chain.memory.venue
        entries == o.chain.history
    IN /\ R!Replays(Empty, Owners, Reduce, o.chain)
       /\ \A b \in Blocks : Cardinality({i \in Posted(o) : entries[i].block = b}) <= 1
       /\ \A p \in People :
             LET done == rows[p].stage = "Posted"
             IN /\ Cardinality({i \in Posted(o) : entries[i].who = p}) = (IF done THEN 1 ELSE 0)
                /\ rows[p].free = (IF p = 1 /\ done THEN 3 ELSE 0)
                /\ rows[p].locked = (IF p = 2 /\ ~done THEN 6 ELSE 0)
       /\ \A i \in Posted(o) :
             /\ entries[i].block = rows[entries[i].who].block
             /\ \E e \in DOMAIN o.inputs : entries[i] = Post(o.inputs[e])
       /\ \A e \in o.accepted : \E i \in Posted(o) : entries[i] = Post(o.inputs[e])
====
