--------------------------- MODULE ReactorFillTrace ----------------------------
EXTENDS WorkflowLifecycle
Pay == INSTANCE PositionPayout
TransferOnce == Pay!AttemptBound
NeverMissing == ~Pay!Missing
TraceSteps == Pay!Steps
Matches(o) ==
    /\ Pay!Payout(o, 2, "2") /\ o.request = 4 /\ o.order = 1 /\ o.disposition = 3
    /\ ~o.live /\ o.tick = "180" /\ o.boundaries = 0 /\ o.upperGross = 0
    /\ o.otherFree = 0 /\ o.protocol = 0 /\ o.protocol1 = 1
    /\ o.gross = 3044 /\ o.fee \in {2, 3} /\ o.wallet = o.net /\ o.vault = 3002
=============================================================================
