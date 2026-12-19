----------------------------- MODULE Custody -----------------------------
EXTENDS Integers, Sequences, FiniteSets
IC == INSTANCE ICRules
L == INSTANCE ICRCLedger
C == INSTANCE ICClock
CONSTANT RestoreOnTimeout

\* One authenticated owner and one lifecycle. Subaccount 41 stands for the
\* domain-separated digest of the owner's principal, distinct from treasury.
\* No outstanding proposal fees or other spenders on this subaccount.
Owner == "member"
Wallet == L!Account(Owner,L!None)
Vault == L!Account("governance",41)
Fee == 1
Policy == L!Policy(Fee,1,0,TRUE)
Initial == [k \in {L!Key(Wallet),L!Key(Vault)} |-> IF k = L!Key(Wallet) THEN 8 ELSE 0]
Empty == [phase |-> "Empty", stake |-> 0, unlock |-> 0]
NoRead == -1
VARIABLES clock, ledger, neuron, snapshot, ticket, wire, event
vars == <<clock, ledger, neuron, snapshot, ticket, wire, event>>
now == C!Now(clock,"dao")
balance == ledger.balances[L!Key(Vault)]
Deposits == {i \in DOMAIN ledger.history : ledger.history[i].caller = Owner}
Payments == {i \in DOMAIN ledger.history : ledger.history[i].caller = "governance"}
Init ==
    /\ clock = C!Start({"dao"},0) /\ ledger = L!Start(Initial)
    /\ neuron = Empty /\ snapshot = NoRead
    /\ ticket = [arg |-> L!Transfer(41,Wallet,0,Fee,7,0), attempts |-> 0]
    /\ wire = "Idle" /\ event = "Init"

Tick ==
    /\ now < 3 /\ clock' = C!Advance(clock,"dao",now+1)
    /\ UNCHANGED <<ledger, neuron, snapshot, ticket, wire, event>>

\* Transfers into the staking address cannot be blocked, but never change
\* cached stake. A second deposit after the balance read remains uncredited.
Deposit ==
    /\ Cardinality(Deposits) < 2
    /\ LET arg == L!Transfer(L!None,Vault,3,Fee,Cardinality(Deposits),now)
       IN ledger' = L!Apply(ledger,Policy,now,Owner,arg).state
    /\ UNCHANGED <<clock, neuron, snapshot, ticket, wire, event>>

Refuse(reason) ==
    /\ event' = reason
    /\ UNCHANGED <<clock, ledger, neuron, snapshot, ticket, wire>>

\* Only one authenticated balance read at a time. Indexing the neuron by
\* caller precludes naming another member's slot. A failed read is harmless.
Claim(who) ==
    IF who # Owner THEN Refuse("NotOwner")
    ELSE IF neuron.phase # "Empty" THEN Refuse("Busy")
    ELSE /\ neuron' = [Empty EXCEPT !.phase = "Reading"]
         /\ event' = "ReadSent"
         /\ UNCHANGED <<clock, ledger, snapshot, ticket, wire>>

ReadBalance ==
    /\ neuron.phase = "Reading" /\ snapshot = NoRead
    /\ snapshot' = balance
    /\ UNCHANGED <<clock, ledger, neuron, ticket, wire, event>>

\* "Invalid" covers a wrong ledger or a mismatched account/call binding.
\* A trapping callback leaves the committed read lock in place. Recovery
\* can repeat the balance read in that same operation once the call ends.
Keep(old) == old
ObserveRead(outcome) ==
    /\ neuron.phase = "Reading" /\ snapshot # NoRead
    /\ LET ok == outcome = "Verified" /\ snapshot >= 3
           next == IF ok THEN [Empty EXCEPT !.phase = "Locked", !.stake = snapshot]
                         ELSE Empty
       IN /\ neuron' = IC!HandleResponse(neuron,next,Keep,TRUE,outcome # "Trap",FALSE)
          /\ event' = IF outcome = "Verified" /\ ~ok THEN "Low" ELSE outcome
    /\ snapshot' = NoRead
    /\ UNCHANGED <<clock, ledger, ticket, wire>>

Dissolve ==
    /\ neuron.phase = "Locked"
    /\ neuron' = [neuron EXCEPT !.phase = "Dissolving", !.unlock = now+1]
    /\ event' = "Dissolve"
    /\ UNCHANGED <<clock, ledger, snapshot, ticket, wire>>

\* Bind net amount, owner, fee, memo and timestamp before suspension.
\* No additional claim or disbursement while pending, even on timeout.
Disburse(who) ==
    /\ neuron.phase = "Dissolving"
    /\ IF who # Owner THEN Refuse("UnauthorizedExit")
       ELSE IF now < neuron.unlock THEN Refuse("TooSoon")
       ELSE /\ neuron' = [neuron EXCEPT !.phase = "Sending"]
            /\ ticket' = [arg |-> L!Transfer(Vault.sub,Wallet,neuron.stake-Fee,Fee,7,now),
                          attempts |-> 1]
            /\ wire' = "Pending" /\ event' = "Sent"
            /\ UNCHANGED <<clock, ledger, snapshot>>

\* A timeout does not cancel the original ledger turn. Even if it reaches
\* the ledger later, its reply cannot be used by the timed-out call.
Timeout ==
    /\ wire = "Pending"
    /\ wire' = "TimedOut"
    /\ neuron' = IF RestoreOnTimeout THEN [neuron EXCEPT !.phase = "Dissolving"]
                 ELSE neuron
    /\ event' = "Unknown"
    /\ UNCHANGED <<clock, ledger, snapshot, ticket>>

AtLedger ==
    /\ wire \in {"Pending","TimedOut"}
    /\ LET r == L!Apply(ledger,Policy,now,"governance",ticket.arg)
       IN /\ ledger' = r.state
          /\ wire' = IF wire = "TimedOut" THEN "Uncertain" ELSE r.status
    /\ UNCHANGED <<clock, neuron, snapshot, ticket, event>>

ObserveTransfer(how) ==
    /\ wire \in {"Ok","Duplicate","TooOld"}
    /\ LET success == how = "Delivered" /\ wire \in {"Ok","Duplicate"}
           next == IF success THEN [Empty EXCEPT !.phase = "Paid"] ELSE neuron
       IN /\ neuron' = IC!HandleResponse(neuron,next,Keep,TRUE,how # "Trap",FALSE)
          /\ wire' = IF success THEN "Closed" ELSE "Uncertain"
          /\ event' = IF how = "Delivered" THEN wire ELSE how
    /\ UNCHANGED <<clock, ledger, snapshot, ticket>>

\* Retry exactly once. A too-old result is inconclusive, requiring history
\* reconciliation outside this model. Never reset created_at_time.
Retry ==
    /\ wire = "Uncertain" /\ ticket.attempts = 1 /\ neuron.phase = "Sending"
    /\ ticket' = [ticket EXCEPT !.attempts = 2]
    /\ wire' = "Pending" /\ event' = "Retried"
    /\ UNCHANGED <<clock, ledger, neuron, snapshot>>

Next ==
    \/ Tick \/ Deposit \/ ReadBalance \/ Dissolve \/ AtLedger \/ Retry \/ Timeout
    \/ \E who \in {Owner,"other"} : Claim(who) \/ Disburse(who)
    \/ \E outcome \in {"Verified","Invalid","Trap"} : ObserveRead(outcome)
    \/ \E how \in {"Delivered","Lost","Trap"} : ObserveTransfer(how)
    \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

CustodySafe ==
    /\ (neuron.phase \in {"Locked","Dissolving"} => 3 <= neuron.stake /\ neuron.stake <= balance)
    /\ (neuron.phase \in {"Empty","Reading","Paid"} => neuron.stake = 0)
    /\ (event \in {"Invalid","Low"} => neuron = Empty)
    /\ (neuron.phase = "Sending" /\ Payments = {} => neuron.stake <= balance)
    /\ (neuron.phase = "Sending" =>
          /\ ticket.arg.created >= neuron.unlock
          /\ ticket.arg.amount + Fee = neuron.stake)
    /\ Cardinality(Payments) <= 1
    /\ (neuron.phase = "Paid" => Cardinality(Payments) = 1)
    /\ \A i \in Payments :
          /\ ledger.history[i].arg = ticket.arg
          /\ ticket.arg.to = Wallet /\ ticket.arg.sub = Vault.sub /\ ticket.arg.fee = Fee
    /\ balance = 3*Cardinality(Deposits) - (ticket.arg.amount+Fee)*Cardinality(Payments)
    /\ balance + ledger.balances[L!Key(Wallet)] + Len(ledger.history)*Fee = 8

NeverStaked == ~(neuron.phase = "Locked" /\ neuron.stake = 3 /\ balance = 6)
NeverInvalid == ~(event = "Invalid" /\ neuron.phase = "Empty" /\ balance >= 3)
NeverReadTrap == ~(neuron.phase = "Reading" /\ event = "Trap" /\ balance = 3)
NeverBusy == ~(neuron.phase = "Sending" /\ event = "Busy" /\ wire = "TimedOut")
NeverRecovered == ~(neuron.phase = "Paid" /\ event = "Duplicate")
NeverLost == ~(wire = "Uncertain" /\ event = "Lost" /\ Payments # {} /\ neuron.phase = "Sending")
NeverExpired == ~(neuron.phase = "Sending" /\ event = "TooOld" /\ Payments # {})
NeverEarly == event # "TooSoon"
NeverOutsider == ~(event = "UnauthorizedExit" /\ neuron.phase = "Dissolving" /\ now >= neuron.unlock)
=========================================================================
