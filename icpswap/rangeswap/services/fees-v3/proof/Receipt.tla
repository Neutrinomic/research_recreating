------------------------------ MODULE Receipt ------------------------------
EXTENDS Naturals, Sequences
L == INSTANCE ICRCLedger
IC == INSTANCE ICRules
CONSTANT Bug
VARIABLES ledger, sends, verdict, phase, booked, prior
vars == <<ledger,sends,verdict,phase,booked,prior>>
Receiver == L!Account("Receiver",L!None)
Stage == L!Account("Pool",7)
Vault == L!Account("Pool",L!None)
Fee == 2
Transfer == L!Transfer(L!None,Stage,98,Fee,1,0)
Sweep == L!Transfer(Stage.sub,Vault,94,Fee,2,0)
Seen == \E j \in DOMAIN ledger.history : ledger.history[j] = [caller |-> Receiver.owner, arg |-> Transfer]
Cash(a) == ledger.balances[L!Key(a)]
Init ==
    /\ prior \in {0,2}
    /\ ledger = L!Start([k \in {L!Key(Receiver),L!Key(Stage),L!Key(Vault)} |->
          IF k = L!Key(Receiver) THEN 100 ELSE IF k = L!Key(Stage) THEN prior ELSE 0])
    /\ sends = 0 /\ verdict = "Pending" /\ phase = "Ready" /\ booked = 0
Send ==
    /\ phase = "Ready"
    /\ \E ok \in BOOLEAN :
        /\ sends' = IF IC!Dispatched(TRUE, 0, ok, TRUE) THEN sends + 1 ELSE sends
        /\ phase' = IF sends' > sends THEN "Awaiting" ELSE phase
    /\ UNCHANGED <<ledger,verdict,booked>>
Peer ==
    /\ phase \in {"Awaiting","Unknown"} /\ verdict = "Pending"
    /\ \E fee \in {2,3} :
        LET result == L!Apply(ledger, L!Policy(fee,1,0,TRUE), 0, Receiver.owner, Transfer)
        IN /\ ledger' = result.state /\ verdict' = result.status
    /\ UNCHANGED <<sends,phase,booked>>
Timeout ==
    /\ phase = "Awaiting" /\ phase' = IF Bug THEN "Ready" ELSE "Unknown"
    /\ UNCHANGED <<ledger,sends,verdict,booked>>
Reply ==
    /\ phase = "Awaiting" /\ verdict # "Pending"
    /\ phase' = IF verdict = "Ok" THEN "Confirmed" ELSE "Refused"
    /\ UNCHANGED <<ledger,sends,verdict,booked>>
Recover ==
    /\ phase = "Unknown" /\ Seen /\ phase' = "Recovered"
    /\ UNCHANGED <<ledger,sends,verdict,booked>>
Deposit ==
    /\ phase \in {"Confirmed","Recovered"}
    /\ ledger' = L!Apply(ledger,L!Policy(Fee,1,0,TRUE),0,Vault.owner,Sweep).state
    /\ phase' = "Deposited" /\ booked' = 94
    /\ UNCHANGED <<sends,verdict>>
Next == /\ (Send \/ Peer \/ Timeout \/ Reply \/ Recover \/ Deposit \/ UNCHANGED vars)
        /\ UNCHANGED prior
Spec == Init /\ [][Next]_vars
SafeReceipt ==
    /\ sends <= 1
    /\ (phase = "Refused" => ~Seen /\ Cash(Receiver) = 100)
    /\ (phase \in {"Confirmed","Recovered","Deposited"} => Seen)
    /\ (phase = "Deposited" => Cash(Stage) = prior + 2 /\ booked = 94)
    /\ booked = Cash(Vault)
    /\ Cash(Receiver) + Cash(Stage) + Cash(Vault) + Fee * Len(ledger.history) = 100 + prior
NeverRefused == phase # "Refused"
NeverUnknown == ~(phase = "Unknown" /\ Seen)
NeverRecovered == phase # "Recovered"
NeverDeposit == ~(phase = "Deposited" /\ prior = 2)
=============================================================================
