--------------------------- MODULE FundingTrace ----------------------------
EXTENDS WorkflowLifecycle

\* One Fund handler per execution. Its Candid call is internal to the
\* handler. Detect physical ledger effects separately through the fixture.
AtFund == task.pointer = "/States/Fund"
FundOnce ==
    /\ (AtFund => Committed("Authorize") /\ safety = "Reconcile" /\ attempt <= 1)
    /\ (Committed("Decide") => Committed("Fund"))
LostPull ==
    /\ AtFund /\ phase = "Blocked" /\ uncertain /\ result = "Unknown"
    /\ attempt = 1 /\ transport = "Handler" /\ retry = "Resumed"
    /\ ~Committed("Fund") /\ ~Committed("Decide")
NeverLostPull == ~LostPull

\* The first ledger effect is the approval. A second full pull remains
\* authorized throughout. Only the original transfer is in the ledger.
\* A pause intervenes after the first checkpoint. Confirmation must put
\* the 1,000 received atoms in a reserved refund, with no free credit.
TraceSteps == <<"ReplyLost", "RefundHeld">>
Matches(o) ==
    /\ o.request = 7 /\ o.amount = 1000 /\ o.gross = 1002 /\ o.fee = 2
    /\ o.wallet = 1002 /\ o.vault = 2996 + o.amount /\ o.allowance = 1002
    /\ o.blocks = 2 /\ o.ledgerBlock = 1 /\ o.free = 0 /\ ~o.settled
    /\ IF o.step = "ReplyLost"
       THEN /\ LostPull /\ o.legState = 3 /\ o.receipt = "absent"
            /\ o.decision = 1 /\ o.refundState = 0 /\ o.held = 0
       ELSE /\ phase = "Succeeded" /\ Committed("Fund") /\ Committed("Decide")
            /\ o.legState = 4 /\ o.receipt = "1" /\ o.decision = 3
            /\ o.refundState = 1 /\ o.held = o.amount
=============================================================================
