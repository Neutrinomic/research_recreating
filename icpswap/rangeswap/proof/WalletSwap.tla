--------------------------- MODULE WalletSwap ---------------------------
EXTENDS Integers, Sequences
L == INSTANCE ICRCLedger
R == INSTANCE Rechain
T == INSTANCE TaktRemote
IC == INSTANCE ICRules
CONSTANT CloseOnFirst
VARIABLES minimum, ledgers, chain, jobs, closed
vars == <<minimum, ledgers, chain, jobs, closed>>

\* J8, J17. A funded 4-unit request now has only 2 units of capacity.
\* A minimum of 2 allows that fill. A minimum of 3 requires a full refund.
Assets == {"In", "Out"}
Pool == L!Account("Pool", L!None)
Wallet == L!Account("User", L!None)
P == L!Key(Pool)
W == L!Key(Wallet)
Policy == L!Policy(1, 2, 0, TRUE)
Opening(a) == L!Start([k \in {W,P} |-> IF a = "In" THEN (IF k = W THEN 10 ELSE 0)
                                        ELSE (IF k = W THEN 0 ELSE 2)])
Grant == L!Approve(L!None, Pool, 5, 0, L!None, 1, 10, 0)
Approved == L!Apply(Opening("In"), Policy, 0, Wallet.owner, Grant).state
Pull == L!TransferFrom(L!None, Wallet, Pool, 4, 1, 11, 0)
Funded == L!Apply(Approved, Policy, 0, Pool.owner, Pull).state
Zero == [a \in Assets |-> 0]
Initial == [lock |-> 0, consumed |-> 0, held |-> Zero, paid |-> Zero]
Owners == <<"lock", "consumed", "held", "paid">>
Event(kind, quantity) == [kind |-> kind, quantity |-> quantity]
Reduce(owner, old, e) ==
    CASE e.kind = "Deposit" -> R!Accept(IF owner = "lock" THEN 4 ELSE old)
      [] e.kind = "Decide" ->
         CASE owner = "lock" -> IF old = 4 THEN R!Accept(0) ELSE R!Refuse("Unfunded")
           [] owner = "consumed" -> R!Accept(e.quantity)
           [] owner = "held" -> R!Accept([a \in Assets |-> IF a = "In" THEN 4-e.quantity ELSE e.quantity])
           [] OTHER -> R!Accept(old)
      [] owner = "held" -> IF old[e.kind] = e.quantity /\ e.quantity > 0
                            THEN R!Accept([old EXCEPT ![e.kind] = 0]) ELSE R!Refuse("Stale")
      [] owner = "paid" -> R!Accept([old EXCEPT ![e.kind] = @ + e.quantity])
      [] OTHER -> R!Accept(old)
Write(e) == \E ok \in BOOLEAN : chain' = R!Dispatch(chain, Owners, e, Reduce, TRUE, ~ok).state
m == chain.memory
Init ==
    /\ minimum \in {2, 3}
    /\ ledgers = [a \in Assets |-> IF a = "In" THEN Approved ELSE Opening(a)]
    /\ chain = R!Start(Initial) /\ jobs = [a \in Assets |-> [T!Calling EXCEPT !.phase = "idle", !.attempts = 0, !.awaiting = FALSE]] /\ closed = FALSE

\* The admitted pull can commit before the pool has recorded the receipt.
Debit ==
    /\ ledgers["In"] = Approved
    /\ ledgers' = [ledgers EXCEPT !["In"] = Funded]
    /\ UNCHANGED <<chain, jobs, minimum, closed>>
Lock ==
    /\ ledgers["In"] = Funded /\ Len(chain.history) = 0
    /\ Write(Event("Deposit",4)) /\ UNCHANGED <<ledgers, jobs, minimum, closed>>
Decide ==
    /\ m.lock = 4
    /\ Write(Event("Decide", IF minimum <= 2 THEN 2 ELSE 0))
    /\ UNCHANGED <<ledgers, jobs, minimum, closed>>

\* Local dispatch and peer effect are separate turns. A lost reply can
\* leave cash outside the pool while the reservation is still outstanding.
Due(a) == m.held[a] + m.paid[a]
Transfer(a) == L!Transfer(L!None, Wallet, Due(a)-1, 1, IF a = "In" THEN 12 ELSE 13, 0)
Sent(a) == \E i \in DOMAIN ledgers[a].history :
    ledgers[a].history[i] = [caller |-> Pool.owner, arg |-> Transfer(a)]
Dispatch(a) ==
    /\ jobs[a].phase = "idle" /\ m.held[a] > 1 /\ ~closed
    /\ \E ok \in BOOLEAN :
        jobs' = IF IC!Dispatched(TRUE, 0, ok, TRUE) THEN [jobs EXCEPT ![a] = T!Calling] ELSE jobs
    /\ UNCHANGED <<ledgers, chain, minimum, closed>>
Pay(a) ==
    /\ jobs[a].phase \in {"calling", "blocked"} /\ ~Sent(a)
    /\ LET result == L!Apply(ledgers[a], Policy, 0, Pool.owner, Transfer(a))
       IN /\ result.status = "Ok"
          /\ ledgers' = [ledgers EXCEPT ![a] = result.state]
    /\ UNCHANGED <<jobs, chain, minimum, closed>>
Timeout(a) ==
    /\ jobs[a].phase = "calling"
    /\ jobs' = [jobs EXCEPT ![a] = T!Deadline(@)]
    /\ UNCHANGED <<ledgers, chain, minimum, closed>>
Confirm(a) ==
    /\ Sent(a) /\ m.held[a] > 0
    /\ Write(Event(a, m.held[a]))
    /\ jobs' = IF chain' = chain THEN jobs ELSE [jobs EXCEPT ![a] = T!Reply(@, TRUE, FALSE)]
    /\ closed' = IF chain' = chain THEN closed ELSE (CloseOnFirst \/ chain'.memory.held = Zero)
    /\ UNCHANGED <<ledgers, minimum>>
Next == Debit \/ Lock \/ Decide \/ (\E a \in Assets :
        Dispatch(a) \/ Pay(a) \/ Timeout(a) \/ Confirm(a)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Physical balances count each transfer immediately. Rechain counts it
\* as paid only after the local confirmation is durable.
Debited == Len(ledgers["In"].history) >= 2
Decided == Len(chain.history) >= 2
SafeWalletSwap ==
    /\ R!Replays(Initial, Owners, Reduce, chain)
    /\ (Len(chain.history) > 0 => Debited)
    /\ m.lock = (IF Len(chain.history) = 1 THEN 4 ELSE 0)
    /\ m.consumed = (IF Decided /\ minimum = 2 THEN 2 ELSE 0)
    /\ Due("In") + m.consumed = (IF Decided THEN 4 ELSE 0)
    /\ Due("Out") = m.consumed
    /\ closed = (Decided /\ m.held = Zero)
    /\ \A a \in Assets :
        LET l == ledgers[a]
            before == IF a = "In" THEN (IF Debited THEN 4 ELSE 0) ELSE 2
        IN /\ (m.paid[a] > 0 => Sent(a))
           /\ jobs[a].attempts <= 1
           /\ (jobs[a].phase = "done") = (m.paid[a] > 0)
           /\ l.balances[P] = before - (IF Sent(a) THEN Due(a) ELSE 0)
           /\ l.balances[P] + l.balances[W] + Len(l.history) = (IF a = "In" THEN 10 ELSE 2)

NeverRefundFirst == ~(m.paid["In"] = 2 /\ m.held["Out"] = 2 /\ ~closed)
NeverOutputFirst == ~(m.held["In"] = 2 /\ m.paid["Out"] = 2 /\ ~closed)
NeverBoth == ~(closed /\ m.paid["In"] = 2 /\ m.paid["Out"] = 2)
NeverFullRefund == ~(closed /\ minimum = 3 /\ m.paid["In"] = 4)
NeverLost == ~(jobs["Out"].uncertain /\ Sent("Out") /\ m.held["Out"] = 2)
=========================================================================
