------------------------------ MODULE SpendPath ------------------------------
EXTENDS WorkflowOperations

Prior == IF owner.day = 2 THEN 1 ELSE 0
Spent == Prior + owner.charged
HasBlock == owner.evidence = "Block"
Held == task.name = "Transfer" /\ phase = "Blocked" /\ uncertain
Finished == phase = "Succeeded" /\ Committed("Account")

GrantAccounting ==
    /\ owner.day \in {2, 9}
    /\ owner.held \in 0..1 /\ owner.credit \in 0..1 /\ owner.charged \in 0..1
    /\ owner.free + owner.charged + owner.held = 19
    /\ owner.cash + owner.credit = 19
    /\ owner.free <= owner.cash
    /\ Spent + owner.held <= 2
    /\ (owner.sent # 0 => Committed("Authorize") /\ 2 <= owner.sent /\ owner.sent < 9)
    /\ (owner.credit = 1 => owner.sent # 0)
    /\ (HasBlock => owner.credit = 1)
    /\ (owner.charged = 1 => HasBlock)
    /\ (owner.evidence = "Refused" => owner.credit = 0)
    /\ (Held => owner.held = 1 /\ owner.evidence = "None")
    /\ (task.name = "Transfer" => safety = "Reconcile" /\ attempt <= 1)
    /\ (owner.held = 0 => Committed("Transfer") /\ owner.evidence # "None")
    /\ (phase = "Succeeded" => Finished /\ owner.held = 0 /\ owner.credit = owner.charged)

NeverHeld == ~(Held /\ owner.credit = 1 /\ Spent + owner.held = 2)
NeverExpiredHold == ~(Held /\ owner.day = 9 /\ owner.held = 1)
NeverRecovered == ~(Finished /\ owner.day = 9 /\ owner.charged = 1)
NeverDeclined == ~(Finished /\ owner.evidence = "Refused" /\ owner.free = 19)

\* Gross and net observations use separate units exact to one ledger
\* quantum. The adapter checks the fee, each division and all identities.
TraceSteps == <<"MissingReply", "ExpiredHold", "Accounted">>
Matches(o) ==
    /\ o.stage = task.name /\ o.opening = 20 /\ o.single = 1 /\ o.cap = 2
    /\ o.expired = (owner.day = 9) /\ o.sentDay = owner.sent
    /\ o.cash = owner.cash /\ o.credits = 1 + owner.credit
    /\ o.spent = Spent /\ o.reserved = owner.held /\ o.receipt = HasBlock
    /\ IF o.step = "Accounted"
       THEN Finished /\ HasBlock /\ o.status = "Confirmed" /\ o.decision = "Executed"
       ELSE Held /\ result = "Unknown" /\ o.status = "Blocked" /\ o.decision = "Adopted"
=============================================================================
