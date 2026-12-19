--------------------------- MODULE LpCloseTrace ----------------------------
EXTENDS WorkflowLifecycle
Pay == INSTANCE PositionPayout
TransferOnce == Pay!AttemptBound
NeverMissing == ~Pay!Missing
TraceSteps == Pay!Steps
Matches(o) ==
    /\ Pay!Observed(o, 3, "3") /\ o.request = 4 /\ o.order = 0 /\ o.disposition = 0
    /\ ~o.live /\ o.tick = "60" /\ o.otherFree = 0 /\ o.protocol = 0
    /\ o.gross = 5963 /\ o.fee = 2 /\ o.wallet = 34 + o.net /\ o.vault = 2997
=============================================================================
