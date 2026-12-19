------------------------------ MODULE Staged ------------------------------
EXTENDS Integers, Sequences
L == INSTANCE ICRCLedger
CONSTANT IgnoreMemo
VARIABLES opening, route, ledger, ops, observed
vars == <<opening, route, ledger, ops, observed>>

\* J3/J8. Label 7 stands for the pool subaccount derived from Ada's
\* principal. Its byte encoding and the ledger's evidence are trusted.
Wallet == L!Account("Ada", L!None)
Vault == L!Account("Pool", L!None)
Stage == L!Account(Vault.owner, 7)
Balance(a) == ledger.balances[L!Key(a)]
Ids == 1..2
A == 100
Fee == 2
Target == A + Fee
TopUp == L!Transfer(L!None, Stage, Target - opening, Fee, 0, 0)
Net(i) == IF route[i] = "Deposit" THEN A - Fee ELSE A
Sweep(i) == L!Transfer(Stage.sub, Vault, Net(i), Fee, i, 0)
Request(i) == [caller |-> Vault.owner, arg |-> Sweep(i)]
Receipt(i) == \E j \in DOMAIN ledger.history : ledger.history[j] = Request(i)
HasTopUp == Len(ledger.history) > 0

\* The staged balance covers either sweep, never both. Equal swaps have
\* different memos but identical amounts, accounts, fee and timestamp.
Init ==
    /\ opening \in {0, 40}
    /\ route \in {<<"Deposit", "Swap">>, <<"Swap", "Swap">>}
    /\ ledger = L!Start([k \in {L!Key(Wallet), L!Key(Stage), L!Key(Vault)} |->
          IF k = L!Key(Wallet) THEN 104 - opening ELSE IF k = L!Key(Stage) THEN opening ELSE 0])
    /\ ops = [i \in Ids |-> [phase |-> "New", answer |-> "Pending", sends |-> 0,
                             unused |-> 0, locked |-> 0]]
    /\ observed = "None"

FundStage ==
    /\ ~HasTopUp
    /\ ledger' = L!Apply(ledger, L!Policy(Fee, 1, 0, TRUE), 0, Wallet.owner, TopUp).state
    /\ UNCHANGED <<opening, route, ops, observed>>

\* Both requests target Ada's staged balance. A different principal cannot
\* resume her request. Only the exact cached fee permits dispatch.
Submit(i) ==
    /\ HasTopUp /\ ops[i].phase = "New"
    /\ \E caller \in {"Ada", "Bo"}, fee \in {1, Fee} :
        ops' = [ops EXCEPT ![i] =
            IF caller # Wallet.owner THEN [@ EXCEPT !.phase = "Denied"]
            ELSE IF fee # Fee THEN [@ EXCEPT !.phase = "Stale"]
            ELSE [@ EXCEPT !.phase = "Sent", !.sends = @ + 1]]
    /\ UNCHANGED <<opening, route, ledger, observed>>

\* The ledger judges fee and funds in its own turn. The answer field is
\* ledger truth, hidden from the pool until a successful callback.
Peer(i) ==
    /\ ops[i].phase = "Sent" /\ ops[i].answer = "Pending"
    /\ \E current \in {Fee, 3} :
        LET result == L!Apply(ledger, L!Policy(current, 1, 0, TRUE), 0, Vault.owner, Sweep(i))
        IN /\ ledger' = result.state
           /\ ops' = [ops EXCEPT ![i].answer = result.status]
    /\ UNCHANGED <<opening, route, observed>>

Credit(i, op) ==
    IF route[i] = "Deposit" THEN [op EXCEPT !.phase = "Funded", !.unused = @ + Net(i)]
    ELSE [op EXCEPT !.phase = "Funded", !.locked = @ + Net(i)]

Reply(i) ==
    /\ ops[i].phase = "Sent" /\ ops[i].answer # "Pending"
    /\ \E lost \in BOOLEAN :
        ops' = [ops EXCEPT ![i] =
            IF lost THEN [@ EXCEPT !.phase = "Unknown"]
            ELSE IF @.answer = "Ok" THEN Credit(i, @)
            ELSE [@ EXCEPT !.phase = "Refused"]]
    /\ UNCHANGED <<opening, route, ledger, observed>>

\* Any block can be presented, including the wallet's top-up and the
\* competing request's sweep. Check again on repeated observations.
Observe(i) ==
    /\ ops[i].phase \in {"Sent", "Unknown", "Funded"}
    /\ \E j \in DOMAIN ledger.history :
        LET block == ledger.history[j]
            match == (IF IgnoreMemo THEN [block EXCEPT !.arg.memo = i] ELSE block) = Request(i)
        IN /\ observed' =
                  IF j = 1 THEN "TopUp"
                  ELSE IF ~match THEN (IF ops[i].phase = "Unknown" THEN "OtherWhileUnknown" ELSE "Other")
                  ELSE CASE ops[i].phase = "Funded" -> "Replay"
                         [] ops[i].phase = "Unknown" -> "Recovered"
                         [] OTHER -> "Early"
           /\ ops' = IF match /\ ops[i].phase # "Funded"
                     THEN [ops EXCEPT ![i] = Credit(i, @)] ELSE ops
    /\ UNCHANGED <<opening, route, ledger>>

Next == FundStage \/ (\E i \in Ids : Submit(i) \/ Peer(i) \/ Reply(i) \/ Observe(i))
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

Posted(i) == IF Receipt(i) THEN Net(i) ELSE 0
SafeStaged ==
    /\ (HasTopUp => ledger.history[1] = [caller |-> Wallet.owner, arg |-> TopUp])
    /\ Balance(Wallet) = (IF HasTopUp THEN 0 ELSE 104 - opening)
    /\ Balance(Vault) = Posted(1) + Posted(2)
    /\ Balance(Stage) >= 0 /\ ~(Receipt(1) /\ Receipt(2))
    /\ Balance(Wallet) + Balance(Stage) + Balance(Vault) + Fee * Len(ledger.history) = 104
    /\ \A i \in Ids :
        LET op == ops[i]
            funded == op.phase = "Funded"
        IN /\ op.sends = (IF op.phase \in {"New", "Denied", "Stale"} THEN 0 ELSE 1)
           /\ (op.answer = "Ok") = Receipt(i)
           /\ (op.sends = 0 => op.answer = "Pending")
           /\ (op.phase = "Refused" => op.answer \in {"InsufficientFunds", "BadFee"})
           /\ (funded => Receipt(i))
           /\ op.unused = (IF funded /\ route[i] = "Deposit" THEN 98 ELSE 0)
           /\ op.locked = (IF funded /\ route[i] = "Swap" THEN 100 ELSE 0)

NeverStagingOnly == ~(observed = "TopUp" /\ Balance(Stage) = 102 /\ Balance(Vault) = 0)
NeverDeposit == ~(ops[1].unused = 98 /\ Balance(Stage) = 2 /\ ops[2].answer = "InsufficientFunds")
NeverSwap == ~(opening = 40 /\ ops[2].locked = 100 /\ ops[1].answer = "InsufficientFunds")
NeverRecovered == ~(observed = "Recovered" /\ ops[2].locked = 100)
NeverWrongReceipt == ~(observed = "OtherWhileUnknown" /\ route[1] = "Swap" /\ ops[1].phase = "Unknown"
                       /\ ops[1].answer = "InsufficientFunds" /\ ops[2].locked = 100)
NeverFeeRefusal == ~(ops[1].answer = "BadFee" /\ ops[1].phase = "Refused" /\ Balance(Stage) = 102)
NeverReplay == ~(observed = "Replay" /\ ops[1].unused = 98)
NeverDenied == ~(ops[1].phase = "Denied" /\ ops[2].phase = "Stale" /\ Balance(Stage) = 102)
============================================================================
