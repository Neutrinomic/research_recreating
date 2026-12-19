------------------------------ MODULE Trade ------------------------------
EXTENDS Naturals, ICRules
CONSTANT TrustPreview
VARIABLES capacity, terms, gate, pool, orders
vars == <<capacity, terms, gate, pool, orders>>

Traders == {"Ada", "Bo"}
Size == 4
Fee == 1
Reserve(n) == IF n > Fee THEN n ELSE 0
Dust(n) == n - Reserve(n)
Empty == [phase |-> "New", locked |-> 0, used |-> 0, gross |-> 0,
          reservedIn |-> 0, reservedOut |-> 0, freeIn |-> 0, freeOut |-> 0,
          denied |-> "None"]
Init ==
    /\ capacity \in {5, 6}
    /\ terms \in {"Partial", "Full", "Protected"}
    /\ gate = "Open"
    /\ pool = [left |-> capacity, received |-> 0]
    /\ orders = [u \in Traders |-> Empty]

\* Both previews see capacity for 4. Funding is a confirmed, unique receipt
\* in this projection. Admission and uncertain ledger results are separate.
Fund(u) ==
    /\ gate = "Open" /\ orders[u].phase = "New"
    /\ orders' = [orders EXCEPT ![u].phase = "Funded", ![u].locked = Size]
    /\ UNCHANGED <<capacity, terms, gate, pool>>
CloseGate ==
    /\ gate = "Open"
    /\ gate' \in {"Expired", "WithdrawOnly"}
    /\ UNCHANGED <<capacity, terms, pool, orders>>

\* One input atom buys one output atom here. No tick or fee math is inferred.
Minimum(u) == IF u = "Bo" /\ terms = "Protected" THEN 3 ELSE 1
Full(u) == u = "Bo" /\ terms = "Full"
Decision(u, possible) ==
    IF gate # "Open" THEN gate
    ELSE IF possible < Minimum(u) THEN "Slippage"
    ELSE IF Full(u) /\ possible < Size THEN "FullOnly"
    ELSE "None"

Decide(u) ==
    /\ orders[u].phase = "Funded"
    /\ LET possible == IF TrustPreview \/ pool.left >= Size THEN Size ELSE pool.left
           reason == Decision(u, possible)
           used == IF reason = "None" THEN possible ELSE 0
           giveBack == Size - used
           fill == [phase |-> IF used = 0 THEN "Refused" ELSE "Filled",
                    locked |-> 0, used |-> used, gross |-> used,
                    reservedIn |-> Reserve(giveBack), reservedOut |-> Reserve(used),
                    freeIn |-> Dust(giveBack), freeOut |-> Dust(used), denied |-> reason]
           nextPool == [left |-> IF used > pool.left THEN 0 ELSE pool.left - used,
                        received |-> pool.received + used]
       IN \E ok \in BOOLEAN :
          /\ pool' = Commit(pool, nextPool, ok, TRUE)
          /\ orders' = Commit(orders, [orders EXCEPT ![u] = fill], ok, TRUE)
    /\ UNCHANGED <<capacity, terms, gate>>

Next == CloseGate \/ (\E u \in Traders : Fund(u) \/ Decide(u)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

Checked(u) ==
    LET r == orders[u] IN
    /\ r.locked + r.used + r.reservedIn + r.freeIn = (IF r.phase = "New" THEN 0 ELSE Size)
    /\ r.locked = (IF r.phase = "Funded" THEN Size ELSE 0)
    /\ r.gross = r.used /\ r.used <= Size
    /\ r.reservedOut + r.freeOut = r.gross
    /\ r.freeIn <= Fee /\ r.freeOut <= Fee
    /\ r.reservedIn = Reserve(r.reservedIn + r.freeIn)
    /\ r.reservedOut = Reserve(r.gross)
    /\ (r.phase = "Filled" => (r.gross >= Minimum(u) /\ (~Full(u) \/ r.used = Size)))
    /\ (r.phase = "Refused" => (r.used = 0 /\ r.reservedIn = Size))
SafeTrade ==
    /\ pool.left + pool.received = capacity
    /\ pool.received = orders["Ada"].used + orders["Bo"].used
    /\ \A u \in Traders : Checked(u)

NeverPartial == ~(orders["Ada"].used = 4 /\ orders["Bo"].reservedIn = 2 /\ orders["Bo"].reservedOut = 2)
NeverDust == ~(orders["Bo"].used = 4 /\ orders["Ada"].freeOut = 1 /\ orders["Ada"].reservedIn = 3)
NeverFullRefusal == orders["Bo"].denied # "FullOnly"
NeverSlippage == orders["Bo"].denied # "Slippage"
NeverExpiredRefund == ~(orders["Ada"].denied = "Expired" /\ orders["Ada"].reservedIn = Size)
===========================================================================
