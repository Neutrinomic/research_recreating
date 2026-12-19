-------------------------- MODULE StagedExit --------------------------
EXTENDS Integers, Sequences
L == INSTANCE ICRCLedger
CONSTANT UseVault, IgnorePause, TrustIndex
VARIABLES token, policy, probe, paused, ledger, phase, bad, accepted, archived
vars == <<token, policy, probe, paused, ledger, phase, bad, accepted, archived>>

Vault == L!Account("Pool", L!None)
Wallet == L!Account("Ada", L!None)
Stage == L!Account("Pool", 7)
Other == L!Account("Pool", 8)
Original == L!Start([a \in {L!Key(Vault), L!Key(Wallet), L!Key(Stage), L!Key(Other)} |->
      IF a = L!Key(Vault) THEN 1000 ELSE IF a = L!Key(Wallet) THEN 0 ELSE 100])
Fee == token + 2
Arg == L!Transfer(Stage.sub, Wallet, 100-Fee, Fee, 9, 0)
Expected == [caller |-> Vault.owner, arg |-> Arg]
Posted == ledger[token].history = <<Expected>>
CanExit == policy \in {"WithdrawOnly", "Retired", "Full"}

Init ==
    /\ token \in 0..1
    /\ policy \in {"Trading", "WithdrawOnly", "Retired", "Full", "Blocked", "InFlight"}
    /\ probe = FALSE /\ paused = FALSE
    /\ ledger = [i \in 0..1 |-> Original]
    /\ phase = "New" /\ bad = FALSE /\ accepted = FALSE /\ archived = FALSE

Read ==
    /\ ~paused /\ phase = "New" /\ CanExit
    /\ probe' = TRUE /\ phase' = "Reading"
    /\ UNCHANGED <<token, policy, paused, ledger, bad, accepted, archived>>

Fence ==
    /\ paused' = ~paused
    /\ UNCHANGED <<token, policy, probe, ledger, phase, bad, accepted, archived>>

Send ==
    /\ phase = "Reading" /\ probe /\ CanExit /\ (~paused \/ IgnorePause)
    /\ LET request == IF UseVault THEN L!Transfer(Vault.sub, Wallet, 100-Fee, Fee, 9, 0) ELSE Arg
           result == L!Apply(ledger[token], L!Policy(Fee,1,0,TRUE), 0, Vault.owner, request)
       IN /\ ledger' = [ledger EXCEPT ![token] = result.state]
          /\ phase' = "Sent" /\ bad' = paused
    /\ UNCHANGED <<token,policy,probe,paused,accepted,archived>>

\* Already issued transfers may answer while the dispatcher is fenced.
Callback ==
    /\ phase = "Sent"
    /\ phase' \in {"Unknown","Paid"}
    /\ UNCHANGED <<token,policy,probe,paused,ledger,bad,accepted,archived>>

\* Evidence comes from the pinned ledger or its exact archive. A caller
\* suggestion alone cannot substitute for owner, ledger or memo equality.
Reconcile ==
    /\ phase = "Unknown" /\ ~paused
    /\ \E caller \in {"Ada","Bob"}, hint \in {0,1}, peer \in 0..1, archive \in BOOLEAN :
        LET exact == caller = Wallet.owner /\ peer = token /\ hint = 0 /\ Posted
        IN /\ (exact \/ TrustIndex)
           /\ accepted' = exact /\ phase' = "Reconciled" /\ archived' = archive
    /\ UNCHANGED <<token,policy,probe,paused,ledger,bad>>
Next == Read \/ Fence \/ Send \/ Callback \/ Reconcile \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

SafeStagedExit ==
    /\ ~bad /\ ledger[1-token] = Original
    /\ ledger[token].balances[L!Key(Vault)] = 1000
    /\ ledger[token].balances[L!Key(Other)] = 100
    /\ ledger[token].balances[L!Key(Stage)] = (IF Posted THEN 0 ELSE 100)
    /\ ledger[token].balances[L!Key(Wallet)] = (IF Posted THEN 100-Fee ELSE 0)
    /\ (phase \in {"Sent","Unknown","Paid","Reconciled"} => (CanExit /\ Posted))
    /\ (phase = "Reconciled" => accepted)

NeverRetired == ~(policy = "Retired" /\ token = 0 /\ phase = "Paid")
NeverFull == ~(policy = "Full" /\ token = 1 /\ phase = "Paid")
NeverExit == ~(policy = "WithdrawOnly" /\ phase = "Reconciled" /\ ~archived)
NeverArchive == ~(phase = "Reconciled" /\ archived)
NeverFenced == ~(paused /\ phase = "Reading")
NeverLate == ~(paused /\ phase = "Unknown")
=======================================================================
