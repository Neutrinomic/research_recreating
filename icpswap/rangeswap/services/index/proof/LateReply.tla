--------------------------- MODULE LateReply ---------------------------
EXTENDS Naturals, Sequences
IC == INSTANCE ICRules
C == INSTANCE ICCall
R == INSTANCE Rechain

CONSTANT IgnoreFence
VARIABLES chain, view, call, reply, newer, lost, trapped, lostRetry, trapRetry, fenced
vars == <<chain, view, call, reply, newer, lost, trapped, lostRetry, trapRetry, fenced>>

\* Model the last read of a page that already passed both revision checks.
\* One slow request competes with a second refresh on the same pool.
Start == [owner |-> 1]
Reduce(name, old, who) == IF who = old THEN R!Refuse("Unchanged") ELSE R!Accept(who)
Read == [revision |-> Len(chain.history), owner |-> chain.memory.owner]
Init ==
    /\ chain = R!Start(Start)
    /\ view = Read /\ reply = Read /\ call = C!Initial
    /\ newer = FALSE /\ lost = FALSE /\ trapped = FALSE
    /\ lostRetry = FALSE /\ trapRetry = FALSE /\ fenced = FALSE
Move ==
    /\ Len(chain.history) = 0
    /\ \E ok, fits \in BOOLEAN :
        chain' = R!Dispatch(chain, <<"owner">>, 2, Reduce, fits, ~ok).state
    /\ UNCHANGED <<view, call, reply, newer, lost, trapped, lostRetry, trapRetry, fenced>>
Send ==
    /\ C!Ready(call)
    /\ call' = C!Perform(call, TRUE)
    /\ UNCHANGED <<chain, view, reply, newer, lost, trapped, lostRetry, trapRetry, fenced>>
Capture ==
    /\ call.phase = "sent"
    /\ call' = C!Received(call) /\ reply' = Read
    /\ UNCHANGED <<chain, view, newer, lost, trapped, lostRetry, trapRetry, fenced>>
Lost ==
    /\ C!Live(call) /\ call' = C!Unknown(call, call.phase="sent") /\ lost' = TRUE
    /\ UNCHANGED <<chain, view, reply, newer, trapped, lostRetry, trapRetry, fenced>>
\* The second refresh may finish before the first callback executes.
PublishNew ==
    /\ ~newer /\ Len(chain.history) = 1
    /\ view' = Read /\ newer' = TRUE
    /\ UNCHANGED <<chain, call, reply, lost, trapped, lostRetry, trapRetry, fenced>>
Keep(state) == state
Complete ==
    /\ call.phase = "received"
    /\ \E returns \in BOOLEAN :
        LET stale == reply.revision < view.revision
            result == IF ~stale \/ IgnoreFence THEN reply ELSE view
        IN /\ view' = IC!HandleResponse(view, result, Keep, TRUE, returns, TRUE)
           /\ call' = IF returns THEN C!Returned(call) ELSE C!Trapped(call, TRUE)
           /\ fenced' = (fenced \/ (returns /\ stale))
           /\ trapped' = (trapped \/ ~returns)
           /\ lostRetry' = (lostRetry \/ (returns /\ ~stale /\ lost /\ reply.revision = 1))
           /\ trapRetry' = (trapRetry \/ (returns /\ ~stale /\ trapped /\ reply.revision = 1))
    /\ UNCHANGED <<chain, reply, newer, lost>>
Next == Move \/ Send \/ Capture \/ Lost \/ PublishNew \/ Complete
Spec == Init /\ [][Next]_vars
Monotonic ==
    /\ R!Replays(Start, <<"owner">>, Reduce, chain)
    /\ view.revision <= Len(chain.history)
    /\ view.owner = 1 + view.revision
    /\ (newer => view.revision = 1)
NeverFenced == ~fenced
NeverLostRecovery == ~lostRetry
NeverTrapRecovery == ~trapRetry
NeverLate == ~call.late
=====================================================================
