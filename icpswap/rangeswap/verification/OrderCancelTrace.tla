--------------------------- MODULE OrderCancelTrace ----------------------------
EXTENDS WorkflowLifecycle
Pay == INSTANCE PositionPayout
TransferOnce == Pay!AttemptBound
NeverMissing == ~Pay!Missing
TraceSteps == Pay!Steps
Matches(o) ==
    /\ Pay!Observed(o, 3, "3") /\ o.request = 5 /\ o.order = 1 /\ o.disposition = 4
    /\ ~o.live /\ o.tick = "179" /\ o.otherFree = 1 /\ o.protocol = 0
    /\ o.gross = 3038 /\ o.fee = 3 /\ o.wallet = 1 + o.net /\ o.vault = 6016
=============================================================================
