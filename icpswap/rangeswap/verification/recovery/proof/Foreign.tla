----------------------------- MODULE Foreign -----------------------------
EXTENDS Integers, Sequences
L == INSTANCE ICRCLedger
CONSTANT IgnoreRevocation, IgnorePending
VARIABLES epoch, before, state, sentEpoch, ledger, answer, high, replayed
vars == <<epoch, before, state, sentEpoch, ledger, answer, high, replayed>>
Ids == 1..2
Stage == L!Account("Pool", 7)
Wallet == L!Account("Ada", L!None)
Vault == L!Account("Pool", L!None)
Fee == 2
Arg(i) == L!Transfer(Stage.sub, Wallet, 98, Fee, i, 0)
Received(i) == \E j \in DOMAIN ledger.history :
                  ledger.history[j] = [caller |-> Vault.owner, arg |-> Arg(i)]
Outstanding(i) == state[i] \in {"Sent", "Unknown"}
Init ==
    /\ epoch = 0
    /\ before = [i \in Ids |-> 0]
    /\ state = [i \in Ids |-> "New"]
    /\ sentEpoch = [i \in Ids |-> 0]
    /\ answer = [i \in Ids |-> "Pending"]
    /\ ledger = L!Start([k \in {L!Key(Stage),L!Key(Vault),L!Key(Wallet)} |->
                              IF k = L!Key(Stage) THEN 100 ELSE 0])
    /\ high = 0
    /\ replayed = FALSE

\* Two independent balance/fee probes may both observe the same 100 atoms.
Probe(i) ==
    /\ state[i] = "New" /\ epoch # 1 /\ i > high
    /\ ledger.balances[L!Key(Stage)] = 100
    /\ state' = [state EXCEPT ![i] = "Reading"]
    /\ before' = [before EXCEPT ![i] = epoch]
    /\ UNCHANGED <<epoch, sentEpoch, ledger, answer, high, replayed>>

\* Revoke and re-grant the ledger between the probe and the final dispatch.
Change == /\ epoch < 2 /\ epoch' = epoch + 1
          /\ UNCHANGED <<before,state,sentEpoch,ledger,answer,high,replayed>>

Try(i) ==
    /\ state[i] = "Reading"
    /\ LET allowed == /\ epoch # 1 /\ (IgnoreRevocation \/ before[i] = epoch)
                      /\ i > high /\ (IgnorePending \/ ~(\E j \in Ids : Outstanding(j)))
       IN /\ state' = [state EXCEPT ![i] = IF allowed THEN "Sent" ELSE "Denied"]
          /\ sentEpoch' = [sentEpoch EXCEPT ![i] = IF allowed THEN epoch ELSE @]
          /\ high' = IF allowed THEN i ELSE high
    /\ UNCHANGED <<before,epoch,ledger,answer,replayed>>

Post(i) ==
    /\ state[i] = "Sent" /\ answer[i] = "Pending"
    /\ \E fee \in {2,3} :
            LET result == L!Apply(ledger, L!Policy(fee,1,0,TRUE), 0, Vault.owner, Arg(i))
            IN /\ ledger' = result.state
               /\ answer' = [answer EXCEPT ![i] = result.status]
    /\ UNCHANGED <<epoch,before,state,sentEpoch,high,replayed>>

Reply(i) ==
    /\ state[i] = "Sent" /\ answer[i] # "Pending"
    /\ \E lost \in BOOLEAN :
        state' = [state EXCEPT ![i] = IF lost THEN "Unknown"
                                       ELSE IF answer[i] = "Ok" THEN "Paid" ELSE "Refused"]
    /\ UNCHANGED <<epoch,before,sentEpoch,ledger,answer,high,replayed>>

Confirm(i) ==
    /\ Outstanding(i) /\ Received(i)
    /\ state' = [state EXCEPT ![i] = "Confirmed"]
    /\ UNCHANGED <<epoch,before,sentEpoch,ledger,answer,high,replayed>>

Replay ==
    /\ high > 0 /\ ~replayed /\ replayed' = TRUE
    /\ UNCHANGED <<epoch,before,state,sentEpoch,ledger,answer,high>>

Next == Change \/ Replay \/ (\E i \in Ids : Probe(i) \/ Try(i) \/ Post(i) \/ Reply(i) \/ Confirm(i))
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

SafeForeign ==
    /\ Len(ledger.history) <= 1
    /\ ledger.balances[L!Key(Vault)] = 0
    /\ ledger.balances[L!Key(Stage)] = 100 - 100 * Len(ledger.history)
    /\ ledger.balances[L!Key(Wallet)] = 98 * Len(ledger.history)
    /\ \A i \in Ids :
          /\ (Outstanding(i) => high = i)
          /\ (state[i] \notin {"New","Reading","Denied"} =>
               (sentEpoch[i] = before[i] /\ sentEpoch[i] # 1 /\ i <= high))
          /\ (state[i] \in {"Confirmed","Paid"} => Received(i))
          /\ (state[i] = "Refused" => ~Received(i))

NeverPaid == state[1] # "Paid"
NeverLate == ~(state[1] = "Unknown" /\ Received(1) /\ replayed)
NeverRecovered == ~(state[1] = "Confirmed" /\ epoch = 1)
NeverRace == ~(state[1] = "Unknown" /\ state[2] = "Denied" /\ epoch = 0)
NeverRefused == ~(state[1] = "Refused" /\ state[2] = "Paid")
NeverStale == ~(state[1] = "Denied" /\ before[1] = 0 /\ epoch = 2 /\ high = 0)
==========================================================================
