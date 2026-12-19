-------------------------- MODULE PositionPayout --------------------------
EXTENDS WorkflowLifecycle

\* The local LP decision precedes this payment execution. The measured
\* handler result is uncertain, despite an independently observed transfer.
TransferTask == task.pointer = "/States/Transfer"
AttemptBound ==
    /\ (TransferTask => Committed("CheckReservation") /\ safety = "Reconcile" /\ attempt <= 1)
    /\ (Committed("Resolve") => Committed("Transfer"))
Missing ==
    /\ TransferTask /\ phase = "Blocked" /\ uncertain /\ result = "Unknown"
    /\ attempt = 1 /\ transport = "Handler" /\ retry = "Resumed"
    /\ ~Committed("Transfer") /\ ~Committed("Resolve")

Steps == <<"ReplyLost", "ReceiptApplied">>
Payout(o, block, receipt) ==
    /\ o.position = 1 /\ o.worker = "0" /\ o.active = 0
    /\ o.income = 0 /\ o.otherHeld = 0 /\ o.free = 0
    /\ o.block = block /\ o.blocks = 1 + block /\ o.net + o.fee = o.gross
    /\ IF o.step = "ReplyLost"
       THEN /\ Missing /\ o.legState = 3 /\ ~o.settled
            /\ o.receipt = "absent" /\ o.held = o.gross
       ELSE /\ phase = "Succeeded" /\ Committed("Transfer") /\ Committed("Resolve")
            /\ o.legState = 4 /\ o.settled /\ o.receipt = receipt /\ o.held = 0

Observed(o, block, receipt) ==
    /\ Payout(o, block, receipt) /\ o.boundaries = 2
    /\ o.upperGross = (IF o.live THEN 2001550 ELSE 1000000)
=============================================================================
