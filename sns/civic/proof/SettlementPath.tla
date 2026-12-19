--------------------------- MODULE SettlementPath ---------------------------
EXTENDS WorkflowLifecycle
\* Committed means Takt has accepted a successful result. Handler internals
\* and transfers are opaque to this graph. The scenario queries them separately.
RegisteredStake == Committed("Fund") /\ Committed("RecordFunding") /\ Committed("Register")
AuthorizedSweep == RegisteredStake /\ Committed("AuthorizeSweep")
OrderedSettlement ==
    /\ (Committed("Register") => Committed("RecordFunding") /\ Committed("Fund"))
    /\ (task.name = "Collect" => AuthorizedSweep)
    /\ (Committed("Collect") => AuthorizedSweep)
    /\ (Committed("Finish") => Committed("Collect"))
    /\ (phase = "Succeeded" => Committed("Finish") /\ AuthorizedSweep)
    /\ (task.name \in {"Collect", "Fund"} => safety = "Reconcile" /\ attempt <= 1)

LedgerHold == phase = "Blocked" /\ uncertain /\ result = "Unknown"
NeverCollectHold == ~(task.name = "Collect" /\ LedgerHold /\ AuthorizedSweep)
NeverComplete == ~(phase = "Succeeded" /\ Committed("Finish"))

\* Four equal buyers, each 3 ICP, CIV pool 1,000,000, both fees 10,000.
\* Read exact quantities from the two ledgers. Stake uses a decimal string
\* because the CLI restricts native TLC integer observations to 31 bits.
TraceSteps == <<"Fund", "Collect", "Done">>
Matches(o) ==
    /\ o.step = task.name /\ o.bid = 300000000
    /\ o.funded = Committed("RecordFunding")
    /\ o.registered = Committed("Register")
    /\ o.swept = Committed("Finish")
    /\ o.stake = IF o.funded THEN "24999999990000" ELSE "0"
    /\ o.escrow = IF o.swept THEN 0 ELSE o.bid
    /\ o.treasury = IF o.swept THEN o.bid - 10000 ELSE 0
    /\ IF o.step = "Done"
       THEN phase = "Succeeded" /\ o.status = "Settled" /\ AuthorizedSweep
       ELSE LedgerHold /\ o.status = "Blocked" /\ attempt = 1
=============================================================================
