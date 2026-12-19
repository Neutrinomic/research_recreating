---- MODULE GrantOps ----
EXTENDS Naturals, Sequences, FiniteSets
LOCAL R == INSTANCE Rechain
LOCAL IC == INSTANCE ICRules

\* Two admitted executions may belong to one player or to different players.
\* Project only the first open entitlement and its whole-unit grant cash.
\* A competing deposit reservation occupies a seat without this allocation.
Players == {1, 2}
Empty == [venue |-> [p \in Players |-> [cash |-> 0, origin |-> "Empty"]]]
Owners == <<"venue">>
Initial(view) ==
    { [caller |-> mapping, chain |-> R!Start(Empty), accepted |-> {}] :
      mapping \in [DOMAIN view.runs -> Players] }

Reduce(k, old, a) ==
    IF k # "venue" \/ old[a.who].origin # "Empty" THEN R!Refuse("Occupied")
    ELSE R!Accept([old EXCEPT ![a.who].cash = @ + a.amount, ![a.who].origin = a.kind])

\* Read the saved caller again on execution. Storage admission is atomic
\* with the projection. A host trap rolls back the full local turn.
Post(chain, p, admitted) ==
    IF chain.memory.venue[p].origin = "Grant" THEN chain
    ELSE R!Dispatch(chain, Owners, [who |-> p, kind |-> "Grant", amount |-> 250],
                    Reduce, admitted, FALSE).state

\* First reservation only. Approval, transfer and subsequent deposit
\* settlement are outside the projection. They cannot change its origin.
Interleave(o, view) ==
    LET reserve(p) == R!Dispatch(o.chain, Owners,
                    [who |-> p, kind |-> "Deposit", amount |-> 0], Reduce, TRUE, FALSE).state
    IN {[o EXCEPT !.chain = reserve(p)] : p \in Players}

Advance(o, before, after) ==
    IF after.kind # "Local" \/ after.name # "Post" THEN {o}
    ELSE LET e == after.execution
             p == o.caller[e]
             credit == [o EXCEPT !.chain = Post(o.chain, p, TRUE)]
         IN CASE after.event = "Accept" ->
                    \* The generated graph offers every label, including an
                    \* impossible success after a deposit won the race.
                    IF o.chain.memory.venue[p].origin = "Deposit" THEN {credit}
                    ELSE {[credit EXCEPT !.accepted = @ \cup {e}]}
              [] after.event = "Refuse" ->
                    {[o EXCEPT !.chain = Post(o.chain, p, FALSE)]}
              [] after.event = "Trap" -> {IC!Commit(o, credit, FALSE, TRUE)}
              \* The handler may already have posted when packing its result fails.
              [] after.event = "StorageLimit" -> {o, credit}
              [] OTHER -> {o}

Safe(o) ==
    LET book == o.chain.memory.venue
        entries == o.chain.history
    IN /\ R!Replays(Empty, Owners, Reduce, o.chain)
       /\ \A p \in Players :
             /\ book[p].cash = (IF book[p].origin = "Grant" THEN 250 ELSE 0)
             /\ Cardinality({i \in DOMAIN entries : entries[i].who = p})
                = (IF book[p].origin = "Empty" THEN 0 ELSE 1)
       /\ \A e \in o.accepted : book[o.caller[e]].origin = "Grant"
====
