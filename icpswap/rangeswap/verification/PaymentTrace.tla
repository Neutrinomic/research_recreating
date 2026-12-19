--------------------------- MODULE PaymentTrace ----------------------------
EXTENDS WorkflowLifecycle

\* One execution is responsible for one payment. A second execution for
\* the refund is visible through its independent receipt at both samples.
AtTransfer == task.pointer = "/States/Transfer"
TransferOnce ==
    /\ (AtTransfer => Committed("CheckReservation") /\ safety = "Reconcile" /\ attempt <= 1)
    /\ (Committed("Resolve") => Committed("Transfer"))
LostPayout ==
    /\ AtTransfer /\ phase = "Blocked" /\ uncertain /\ result = "Unknown"
    /\ attempt = 1 /\ transport = "Handler" /\ retry = "Resumed"
    /\ ~Committed("Transfer") /\ ~Committed("Resolve")
NeverLostPayout == ~LostPayout

\* The handler's actual ledger write is observed independently through
\* the unarchived ICRC-3 fixture. Unknown retains gross, even though the
\* wallet already received net. The exact receipt consumes it once.
TraceSteps == <<"ReplyLost", "ReceiptApplied">>
Matches(o) ==
    /\ o.request = 7 /\ o.gross = 2995 /\ o.fee = 3 /\ o.free = 0
    /\ o.wallet = 2992 /\ o.wallet + o.fee = o.gross /\ o.vault + o.gross = 2996
    /\ o.blocks = 1 /\ o.ledgerBlock = 0 /\ o.refundBlock = 2 /\ o.refundGross = 985
    /\ IF o.step = "ReplyLost"
       THEN /\ LostPayout /\ o.legState = 3 /\ ~o.settled
            /\ o.receipt = "absent" /\ o.held = o.gross
       ELSE /\ phase = "Succeeded" /\ Committed("Transfer") /\ Committed("Resolve")
            /\ o.legState = 4 /\ o.settled /\ o.receipt = "0" /\ o.held = 0
=============================================================================
