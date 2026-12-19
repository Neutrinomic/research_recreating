------------------------------ MODULE Stake ------------------------------
EXTENDS ICRules, ICClock
CONSTANT EarlyRelease
VARIABLES clock, account, event, valid, waited
vars == <<clock, account, event, valid, waited>>

\* Gross entitlements only. Liquid denotes gross released units including
\* network fees. Treasury denotes earned rejection fees, possibly unswept.
\* Custody and Transfer separately model external settlement and receipts.
\* One owner's first neuron and one proposal. Governance supplies the
\* decision internally. No caller can choose the outcome in this model.
Supply == 3
Fee == 1
Callers == {"owner", "outsider"}
now == Now(clock, "dao")
remaining == IF account.unlock > now THEN account.unlock - now ELSE account.delay
eligible == remaining >= 2 /\ account.stake >= 2
age == IF account.delay > 0 THEN now - account.since ELSE 0

Init ==
    /\ clock = Start({"dao"}, 0)
    /\ account = [liquid |-> Supply, stake |-> 0, held |-> 0, treasury |-> 0,
                  delay |-> 0, unlock |-> 0, since |-> 0, snapshot |-> 0,
                  phase |-> "Empty", decision |-> "None"]
    /\ event = "Init"
    /\ valid = TRUE
    /\ waited = FALSE

Tick ==
    /\ now < 4
    /\ clock' = Advance(clock, "dao", now + 1)
    /\ event' = "Tick"
    /\ UNCHANGED <<account, valid, waited>>

\* Check each committed change against the pre-turn authority and lock.
\* event, valid and waited are observations for TLC, outside the stored account.
Audit(who, op, after) ==
    /\ IF op \in {"Adopt", "Reject"}
       THEN who = "governance" /\ account.held = Fee
       ELSE who = "owner"
    /\ (after.liquid > account.liquid =>
          /\ account.unlock > 0 /\ now >= account.unlock /\ account.held = 0
          /\ after.liquid = account.liquid + account.stake)
    /\ (op = "Reserve" => eligible /\ account.held = 0 /\ after.snapshot = account.stake)
    /\ (op = "Start" => after.unlock = now + account.delay /\ after.since = 0)
    /\ (op = "Stop" => after.since = now /\ after.delay + now = account.unlock)

Refuse(reason) ==
    /\ event' = reason
    /\ waited' = (waited \/ reason = "PendingFee")
    /\ UNCHANGED <<clock, account, valid>>

Write(who, op, proposed) ==
    IF who = "outsider" THEN Refuse("Unauthorized")
    ELSE
        /\ UNCHANGED <<clock, waited>>
        /\ \E returns \in BOOLEAN :
            /\ account' = Commit(account, proposed, returns, TRUE)
            /\ event' = IF returns THEN op ELSE "Trap"
            /\ valid' = (valid /\ (IF returns THEN Audit(who, op, account') ELSE account' = account))

Lock(who) ==
    /\ account.phase = "Empty"
    /\ \E amount, delay \in 2..3 :
        Write(who, "Lock", [account EXCEPT !.phase = "Locked", !.stake = amount,
                           !.liquid = @ - amount, !.delay = delay, !.since = now])

StartDissolving(who) ==
    /\ account.phase = "Locked"
    /\ Write(who, "Start", [account EXCEPT !.phase = "Dissolving",
                           !.unlock = now + account.delay, !.delay = 0, !.since = 0])

StopDissolving(who) ==
    /\ account.phase = "Dissolving" /\ now < account.unlock
    /\ Write(who, "Stop", [account EXCEPT !.phase = "Locked", !.delay = remaining,
                          !.unlock = 0, !.since = now])

Reserve(who) ==
    /\ eligible
    /\ IF account.decision = "Pending" THEN Refuse("Busy")
       ELSE /\ account.decision = "None"
            /\ Write(who, "Reserve", [account EXCEPT !.decision = "Pending",
                         !.snapshot = account.stake, !.stake = @ - Fee, !.held = Fee])

Settle ==
    /\ account.decision = "Pending"
    /\ \/ Write("governance", "Adopt", [account EXCEPT !.decision = "Adopted",
                                               !.stake = @ + account.held, !.held = 0])
       \/ Write("governance", "Reject", [account EXCEPT !.decision = "Rejected",
                                                !.treasury = @ + account.held, !.held = 0])

Disburse(who) ==
    /\ account.phase = "Dissolving"
    /\ IF ~EarlyRelease /\ now < account.unlock THEN Refuse("TooSoon")
       ELSE IF account.held > 0 THEN Refuse("PendingFee")
       ELSE Write(who, "Disburse", [account EXCEPT !.phase = "Paid", !.unlock = 0,
                                    !.liquid = @ + account.stake, !.stake = 0])

Next ==
    \/ Tick \/ Settle
    \/ \E who \in Callers :
         Lock(who) \/ StartDissolving(who) \/ StopDissolving(who)
         \/ Reserve(who) \/ Disburse(who)
    \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

StakeSafe ==
    /\ valid
    /\ account.liquid + account.stake + account.held + account.treasury = Supply
    /\ account.liquid \in 0..Supply /\ account.stake \in 0..Supply
    /\ account.held = (IF account.decision = "Pending" THEN Fee ELSE 0)
    /\ account.treasury = (IF account.decision = "Rejected" THEN Fee ELSE 0)
    /\ (account.snapshot > 0 /\ account.phase # "Paid" =>
          account.snapshot = account.stake + account.held + account.treasury)
    /\ (account.phase = "Paid" => account.held = 0 /\ account.stake = 0)
    /\ (account.phase = "Locked" <=> account.delay \in 1..3)
    /\ (account.phase = "Dissolving" <=> account.unlock > 0)
    /\ remaining \in 0..3 /\ age \in 0..now
    /\ (account.phase # "Locked" => account.since = 0)

NeverReleased == ~(waited /\ event = "Disburse" /\ account.decision = "Rejected" /\ account.liquid = Supply - Fee)
NeverBlocked == event # "PendingFee"
NeverUnauthorized == ~(event = "Unauthorized" /\ account.unlock > 0 /\ now >= account.unlock)
NeverRefunded == ~(event = "Adopt" /\ account.stake = account.snapshot)
NeverRelocked == ~(event = "Stop" /\ remaining = 1 /\ age = 0)
NeverTrapped == ~(event = "Trap" /\ account.decision = "Pending")
==========================================================================
