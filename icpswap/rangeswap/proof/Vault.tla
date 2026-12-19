------------------------------ MODULE Vault ------------------------------
EXTENDS Integers, Sequences
L == INSTANCE ICRCLedger
CONSTANT SpendReserved
VARIABLES ledger, accounts, pool, result
vars == <<ledger, accounts, pool, result>>

\* J4/J7/J8/J17. One input token. The opening vault includes LP capital,
\* two old unused balances and Ada's already received and locked funding.
Users == {"Ada", "Bo"}
Old == [Ada |-> 2, Bo |-> 3]
Capital == 5
Funding == 4
Fee == 1
Opening == Capital + Old.Ada + Old.Bo + Funding
Key(u) == L!Key(L!Account(u, L!None))
Init ==
    /\ ledger = L!Start([k \in {Key("Pool"), Key("Ada"), Key("Bo")} |->
                         IF k = Key("Pool") THEN Opening ELSE 0])
    /\ accounts = [u \in Users |-> [free |-> Old[u], reserve |-> 0, phase |-> "Idle"]]
    /\ pool = [inventory |-> Capital, locked |-> Funding, fill |-> 0, spent |-> 0]
    /\ result = [u \in Users |-> "Pending"]

\* Ada's remaining input is either fee-sized dust or a fee-plus-one refund.
Decide ==
    /\ pool.locked = Funding
    /\ \E refund \in {Fee, Fee + 1} :
       /\ pool' = [pool EXCEPT !.inventory = @ + Funding - refund,
                               !.locked = 0, !.fill = Funding - refund]
       /\ accounts' = [accounts EXCEPT !.Ada =
            IF refund > Fee THEN [@ EXCEPT !.phase = "Reserved", !.reserve = refund]
            ELSE [@ EXCEPT !.phase = "Dust", !.free = @ + refund]]
    /\ UNCHANGED <<ledger, result>>

\* Bo withdraws independently. Ada can make one competing local trade.
\* The fault raids her refund to cover a shortfall. Vault totals alone
\* still balance, so the exact reservation matters.
Withdraw ==
    /\ accounts.Bo.phase = "Idle"
    /\ accounts' = [accounts EXCEPT !.Bo = [phase |-> "Reserved", free |-> 0, reserve |-> Old.Bo]]
    /\ UNCHANGED <<ledger, pool, result>>
Spend ==
    /\ pool.spent = 0
    /\ \E n \in 2..4 :
       LET borrowed == IF n > accounts.Ada.free THEN n - accounts.Ada.free ELSE 0
       IN /\ borrowed <= (IF SpendReserved THEN accounts.Ada.reserve ELSE 0)
          /\ accounts' = [accounts EXCEPT !.Ada.free = @ + borrowed - n,
                                          !.Ada.reserve = @ - borrowed]
          /\ pool' = [pool EXCEPT !.spent = n, !.inventory = @ + n]
    /\ UNCHANGED <<ledger, result>>

\* An ICRC-1 transfer can commit before the pool learns the outcome.
\* A changed fee at the ledger gives a definitive BadFee refusal.
Transfer(u, n) == L!Transfer(L!None, L!Account(u, L!None), n - Fee, Fee,
                             IF u = "Ada" THEN 11 ELSE 12, 0)
Peer(u) ==
    /\ accounts[u].phase = "Reserved" /\ result[u] = "Pending"
    /\ \E fee \in {Fee, Fee + 1} :
       LET r == L!Apply(ledger, L!Policy(fee, 1, 0, TRUE), 0, "Pool", Transfer(u, accounts[u].reserve))
       IN /\ ledger' = r.state /\ result' = [result EXCEPT ![u] = r.status]
    /\ UNCHANGED <<accounts, pool>>
Resolve(u) ==
    /\ accounts[u].phase = "Reserved" /\ result[u] \in {"Ok", "BadFee"}
    /\ accounts' = [accounts EXCEPT ![u].phase = IF result[u] = "Ok" THEN "Delivered" ELSE "Released",
                                    ![u].free = IF result[u] = "BadFee" THEN @ + accounts[u].reserve ELSE @,
                                    ![u].reserve = 0]
    /\ UNCHANGED <<ledger, pool, result>>
Next == Decide \/ Withdraw \/ Spend \/ (\E u \in Users : Peer(u) \/ Resolve(u)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

Gross(u) == IF u = "Ada" THEN Funding - pool.locked - pool.fill ELSE Old.Bo
Paid(u) ==
    /\ Gross(u) > Fee
    /\ \E i \in DOMAIN ledger.history :
       ledger.history[i] = [caller |-> "Pool", arg |-> Transfer(u, Gross(u))]
Pending(u) == IF Paid(u) /\ accounts[u].phase = "Reserved" THEN Gross(u) ELSE 0
Attributed(u) ==
    LET a == accounts[u]
        delivered == IF a.phase = "Delivered" THEN Gross(u) ELSE 0
    IN /\ a.free >= 0
       /\ a.free + a.reserve + delivered + (IF u = "Ada" THEN pool.spent ELSE 0)
          = Old[u] + (IF u = "Ada" THEN Gross(u) ELSE 0)
       /\ (a.phase = "Dust") = (0 < Gross(u) /\ Gross(u) <= Fee)
       /\ a.reserve = (IF a.phase = "Reserved" THEN Gross(u) ELSE 0)
       /\ (a.phase = "Delivered" => Paid(u))
       /\ (a.phase = "Released" => result[u] = "BadFee")
       /\ (result[u] # "Pending" => Gross(u) > Fee /\ a.phase # "Idle")
       /\ (result[u] = "Ok") = Paid(u)
       /\ ledger.balances[Key(u)] = (IF Paid(u) THEN Gross(u) - Fee ELSE 0)
SafeVault ==
    /\ (accounts.Ada.phase = "Idle") = (pool.locked = Funding)
    /\ pool.inventory = Capital + pool.fill + pool.spent
    /\ ledger.balances[Key("Pool")] + Pending("Ada") + Pending("Bo")
       = pool.inventory + pool.locked + accounts.Ada.free + accounts.Bo.free
         + accounts.Ada.reserve + accounts.Bo.reserve
    /\ ledger.balances[Key("Pool")] + ledger.balances[Key("Ada")] + ledger.balances[Key("Bo")]
       + Fee * Len(ledger.history) = Opening
    /\ \A u \in Users : Attributed(u)

NeverLockedSpend == ~(pool.locked = Funding /\ pool.spent = Old.Ada /\ accounts.Bo.reserve = Old.Bo)
NeverDustSpend == ~(accounts.Ada.phase = "Dust" /\ pool.spent = Old.Ada + Fee)
NeverReserved == ~(accounts.Ada.reserve = Fee + 1 /\ pool.spent = Old.Ada /\ accounts.Ada.free = 0)
NeverPaidPending == ~(Pending("Ada") = Fee + 1 /\ accounts.Bo.phase = "Released")
NeverReleasedSpend == ~(accounts.Ada.phase = "Released" /\ pool.spent = Old.Ada + Fee + 1)
NeverOtherPaid == ~(accounts.Bo.phase = "Delivered" /\ Pending("Ada") > 0)
===========================================================================
