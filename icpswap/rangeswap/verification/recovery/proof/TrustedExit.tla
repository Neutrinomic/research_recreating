----------------------------- MODULE TrustedExit -----------------------------
EXTENDS Integers, Sequences
L == INSTANCE ICRCLedger
CONSTANT Fault
VARIABLES policy, fenced, budget, changed, phase, ledger
vars == <<policy, fenced, budget, changed, phase, ledger>>
Policies == [mode : {"Trading","WithdrawOnly","Retired","Paused","RetiredPaused"},
             trusted : BOOLEAN, denied : BOOLEAN]
Stage == L!Account("Pool", 7)
Wallet == L!Account("Ada", L!None)
Vault == L!Account("Pool", L!None)
Initial == L!Start([k \in {L!Key(Stage),L!Key(Vault),L!Key(Wallet)} |->
                    IF k = L!Key(Stage) THEN 100 ELSE IF k = L!Key(Vault) THEN 700 ELSE 0])
Arg == L!Transfer(Stage.sub, Wallet, 98, 2, 9, 0)
Expected == policy.mode \in {"Trading","WithdrawOnly","Retired"}
            /\ policy.trusted /\ ~policy.denied /\ ~fenced /\ budget /\ ~changed
Permit == policy.mode \notin {"Paused","RetiredPaused"}
          /\ (Fault # "OldPolicy" \/ policy.mode = "Trading")
          /\ (Fault = "IgnoreTrust" \/ policy.trusted)
          /\ ~policy.denied /\ ~fenced /\ budget
          /\ (Fault = "IgnoreChange" \/ ~changed)
Init ==
    /\ policy \in Policies /\ fenced \in BOOLEAN /\ budget \in BOOLEAN
    /\ changed = FALSE /\ phase = "New" /\ ledger = Initial

Probe ==
    /\ phase = "New"
    /\ phase' = IF Permit THEN "Reading" ELSE "Rejected"
    /\ UNCHANGED <<policy, fenced, budget, changed, ledger>>

\* Generation changes include revocation followed by reauthorization.
\* A dispatch pause by itself does not advance either policy generation.
Rotate ==
    /\ phase = "Reading" /\ ~changed /\ changed' = TRUE
    /\ policy' \in Policies
    /\ UNCHANGED <<fenced, budget, phase, ledger>>
Pause ==
    /\ phase = "Reading" /\ ~fenced /\ fenced' = TRUE
    /\ UNCHANGED <<policy, budget, changed, phase, ledger>>
Commit ==
    /\ phase = "Reading"
    /\ phase' = IF Permit THEN "Sent" ELSE "Rejected"
    /\ ledger' = IF Permit THEN L!Apply(ledger, L!Policy(2,1,0,TRUE), 0, Vault.owner, Arg).state
                            ELSE ledger
    /\ UNCHANGED <<policy, fenced, budget, changed>>
Next == Probe \/ Rotate \/ Pause \/ Commit \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

TrustedExit ==
    /\ (phase = "Sent" => Expected)
    /\ (phase = "Rejected" => ~Expected)
    /\ (phase # "Sent" => ledger = Initial)
    /\ (phase = "Sent" =>
         /\ ledger.history = <<[caller |-> Vault.owner, arg |-> Arg]>>
         /\ ledger.balances[L!Key(Stage)] = 0
         /\ ledger.balances[L!Key(Wallet)] = 98
         /\ ledger.balances[L!Key(Vault)] = 700)

NeverWithdrawOnly == ~(phase = "Sent" /\ policy.mode = "WithdrawOnly")
NeverRetired == ~(phase = "Sent" /\ policy.mode = "Retired")
NeverUntrusted == ~(phase = "Rejected" /\ policy.mode = "Retired" /\ ~policy.trusted
                    /\ ~policy.denied /\ ~fenced /\ budget /\ ~changed)
NeverDenied == ~(phase = "Rejected" /\ policy.mode = "WithdrawOnly" /\ policy.trusted
                 /\ policy.denied /\ ~fenced /\ budget /\ ~changed)
NeverPaused == ~(phase = "Rejected" /\ policy.mode = "RetiredPaused" /\ policy.trusted
                 /\ ~policy.denied /\ ~fenced /\ budget /\ ~changed)
NeverStale == ~(phase = "Rejected" /\ policy.mode = "Retired" /\ policy.trusted
                /\ ~policy.denied /\ ~fenced /\ budget /\ changed)
NeverLimited == ~(phase = "Rejected" /\ policy.mode = "Retired" /\ policy.trusted
                  /\ ~policy.denied /\ ~fenced /\ ~budget /\ ~changed)
=============================================================================
