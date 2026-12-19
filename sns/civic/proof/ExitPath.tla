----------------------------- MODULE ExitPath ------------------------------
EXTENDS WorkflowOperations
\* Treat peer effect, evidence, and local accounting as separate facts.
\* Safety applies even to a terminal Takt success carrying a refusal.
\* Each named invariant is the projection onto a post-unlock payout
\* with a settled rejection fee. The original, broader TLA+ models remain
\* independent checks. No refinement of all histories is implied.
TransferSafe ==
    /\ owner.debits \in 0..1 /\ owner.sends \in 1..2
    /\ owner.gain = 1599990000 * owner.debits
    /\ (owner.debits = 1 => Committed("Authorize"))
    /\ (owner.evidence = "Exact" => owner.debits = 1)
    /\ (owner.evidence = "Declined" => owner.debits = 0)
    /\ (Committed("Transfer") => owner.evidence # "None")
    /\ (owner.paid => owner.evidence = "Exact")
    /\ (task.name = "Transfer" => safety = "Reconcile" /\ attempt <= 1)

CustodySafe ==
    /\ owner.vault = 1610000000 - 1600000000 * owner.debits
    /\ owner.vault + owner.gain + 10000 * owner.debits = 1610000000
    /\ (owner.debits = 0 => owner.stake <= owner.vault)
    /\ (owner.debits = 1 => owner.hold \/ owner.paid)
    /\ (owner.paid => owner.vault = 10000000 /\ owner.stake = 0)
    /\ (phase = "Blocked" => owner.hold)

\* A delayed receipt keeps the owner's cached stake locked while the
\* external debit may already be visible. Count gross entitlements once.
StakeSafe ==
    LET released == IF owner.paid THEN owner.gain + 10000 ELSE 0
    IN /\ owner.stake + 100000000 + released = 1700000000
       /\ (owner.hold => owner.stake = 1600000000)
       /\ (owner.paid <=> ~owner.hold /\ owner.evidence = "Exact")
       /\ (owner.evidence = "Declined" => owner.stake = 1600000000)

RecordedSafe ==
    /\ owner.council = IF owner.hold THEN 1 ELSE 0
    /\ (phase = "Blocked" => owner.funds = 1 /\ owner.council = 1)
    /\ (owner.funds = 0 => ~owner.hold \/ owner.evidence = "Exact")
    /\ (~owner.hold => Committed("Transfer") /\ owner.funds = 0)
    /\ (phase = "Succeeded" => Committed("Account") /\ ~owner.hold)

Missing == phase = "Blocked" /\ uncertain /\ result = "Unknown"
NeverMissing == ~(Missing /\ owner.debits = 1 /\ owner.hold)
NeverVerified == ~(owner.funds = 0 /\ owner.hold /\ owner.evidence = "Exact")
NeverPaid == ~(phase = "Succeeded" /\ owner.paid)
NeverDeclined == ~(phase = "Succeeded" /\ owner.evidence = "Declined")

\* The pre-admission facts span the installed claim, proposal, unlock and
\* fee transfer. They are read by the adapter, not generated Takt steps.
TraceSteps == <<"Transfer", "Done">>
Matches(o) ==
    /\ o.step = task.name /\ o.operation = "3"
    /\ o.deposit = 1700000000 /\ o.credited = o.deposit
    /\ o.reservedFee = 100000000 /\ o.assessed = o.reservedFee
    /\ o.feeCredit + 10000 = o.assessed
    /\ o.gross + o.assessed = o.credited /\ o.network = 10000
    /\ o.unlocked /\ o.principalMatches /\ o.memoMatches
    /\ o.stake = owner.stake /\ o.withdrawing = owner.hold
    /\ o.vault = owner.vault /\ o.gain = owner.gain
    /\ o.councilReserved = owner.council /\ o.fundsReserved = owner.funds
    /\ o.accounted = owner.paid /\ o.receipt = (owner.funds = 0)
    /\ o.councilRows + o.councilReserved = 2
    /\ o.fundsRows + o.fundsReserved = 2
    /\ o.attempts = owner.sends /\ owner.sends = 1
    /\ IF o.step = "Transfer"
       THEN Missing /\ o.status = "Blocked" /\ owner.debits = 1
       ELSE phase = "Succeeded" /\ o.status = "Confirmed" /\ owner.paid
=============================================================================
