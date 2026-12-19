--------------------------- MODULE OrderFillTrace ----------------------------
EXTENDS WorkflowLifecycle
Pay == INSTANCE PositionPayout
TransferOnce == Pay!AttemptBound
NeverMissing == ~Pay!Missing
TraceSteps == Pay!Steps
Matches(o) ==
    /\ Pay!Observed(o, 2, "2") /\ o.request = 4 /\ o.order = 1 /\ o.disposition = 3
    /\ ~o.live /\ o.tick = "-181" /\ o.otherFree = 0 /\ o.protocol = 1
    /\ o.gross = 3044 /\ o.fee = 2 /\ o.wallet = o.net /\ o.vault = 6014
=============================================================================
