--------------------------- MODULE LpIncomeTrace ----------------------------
EXTENDS WorkflowLifecycle
Pay == INSTANCE PositionPayout
TransferOnce == Pay!AttemptBound
NeverMissing == ~Pay!Missing
TraceSteps == Pay!Steps
Matches(o) ==
    /\ Pay!Observed(o, 4, "4") /\ o.request = 1 /\ o.order = 0 /\ o.disposition = 0
    /\ o.live /\ o.tick = "-61" /\ o.otherFree = 0 /\ o.protocol = 1
    /\ o.gross + o.protocol = 9 /\ o.fee = 2 /\ o.wallet = o.net /\ o.vault = 12988
=============================================================================
