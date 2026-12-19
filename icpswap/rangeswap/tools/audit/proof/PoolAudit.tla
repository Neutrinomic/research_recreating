------------------------------ MODULE PoolAudit ------------------------------
EXTENDS Naturals, Sequences
R == INSTANCE Rechain
CONSTANT SkipGuard, AcceptPartial
VARIABLES chain, operator, pages, leaked, accepted, denied
vars == <<chain, operator, pages, leaked, accepted, denied>>
Owners == <<"held">>
Initial == [held |-> 0]
Log == <<2, 0>>
Reduce(owner, old, amount) ==
    IF amount = old THEN R!Refuse("Already set") ELSE R!Accept(amount)
Init ==
    /\ chain = R!Start(Initial)
    /\ operator \in BOOLEAN
    /\ pages = <<>> /\ leaked = FALSE /\ accepted = <<>> /\ denied = FALSE

Write ==
    /\ Len(chain.history) < Len(Log)
    /\ chain' = R!Dispatch(chain, Owners, Log[Len(chain.history)+1], Reduce, TRUE, FALSE).state
    /\ UNCHANGED <<operator, pages, leaked, accepted, denied>>

\* Recheck current authority on each query, including after revocation.
Read ==
    /\ Len(pages) < Len(chain.history)
    /\ denied' = ~(operator \/ SkipGuard)
    /\ pages' = IF denied' THEN pages ELSE Append(pages, chain.history[Len(pages)+1])
    /\ leaked' = (leaked \/ (~operator /\ pages' # pages))
    /\ UNCHANGED <<operator, chain, accepted>>

\* Equality models a valid, domain-bound chain through the certified tip.
\* A change during pagination must restart the reader or pin a prefix.
Accept ==
    /\ operator /\ pages # <<>>
    /\ (pages = chain.history \/ AcceptPartial)
    /\ accepted' = <<pages, chain>>
    /\ UNCHANGED <<operator, pages, chain, leaked, denied>>

Role ==
    /\ operator' = ~operator /\ denied' = FALSE
    /\ UNCHANGED <<pages, chain, leaked, accepted>>
Next == Write \/ Read \/ Role \/ Accept
Spec == Init /\ [][Next]_vars
SafeAudit ==
    /\ ~leaked
    /\ R!Replays(Initial, Owners, Reduce, chain)
    /\ (accepted # <<>> =>
        /\ accepted[1] = accepted[2].history
        /\ R!Replays(Initial, Owners, Reduce, [accepted[2] EXCEPT !.history = accepted[1]]))
NeverHeld == ~(accepted # <<>> /\ accepted[2].memory.held = 2)
NeverPaid == ~(accepted # <<>> /\ Len(accepted[1]) = 2 /\ accepted[2].memory.held = 0)
NeverRevoked == ~(denied /\ ~operator /\ Len(pages) = 1 /\ Len(chain.history) = 2)
=============================================================================
