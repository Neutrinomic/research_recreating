----------------------------- MODULE SaleRefund -----------------------------
EXTENDS WorkflowOperations
S == INSTANCE SaleBook
\* Confirmations are frozen in admission order. Whether or not a refund
\* completes, its gross may never include the accepted proceeds of a sale.
Raised == S!Total(owner.accepted)
Count == FS!Cardinality({i \in 1..5 : owner.accepted[i] > 0})
ProtectedSale ==
    /\ Raised <= 24
    /\ (owner.live <=> Raised >= 6 /\ Count >= 3)
    /\ S!Total(owner.allocated) <= 1000
    /\ owner.registered = owner.allocated
    /\ owner.treasury = IF owner.live THEN 5000*Raised - Count ELSE 0
    /\ owner.held = IF owner.accounted THEN 0 ELSE owner.gross
    /\ owner.gross = 5000*(owner.deposits[5]-owner.swept[5]) /\ owner.gross > 1
    /\ (owner.posted => owner.authorized)
    /\ (owner.receipt => owner.posted /\ Committed("Transfer"))
    /\ (owner.accounted => Committed("Account") /\ Committed("Transfer") /\ owner.authorized)
    /\ (owner.refund[5] > 0 => owner.accounted /\ owner.receipt)
    /\ (phase = "Succeeded" => owner.accounted)
    /\ \A i \in 1..5 :
       LET bid == owner.accepted[i]
           prior == S!Total([j \in 1..5 |-> IF j < i THEN owner.accepted[j] ELSE 0])
           d == owner.deposits[i]
           stake == owner.registered[i]
           sweep == owner.swept[i]
       IN /\ bid > 0 /\ bid <= d /\ bid <= 6 /\ prior+bid <= 24
          /\ (bid = d \/ bid = 6 \/ prior+bid = 24)
          /\ (owner.live => sweep = bid /\ stake > 0 /\ stake*Raised <= 1000*bid
                                      /\ (stake+1)*Raised > 1000*bid)
          /\ (~owner.live => stake = 0 /\ sweep = 0)
          /\ (owner.refund[i] = 0 \/ owner.refund[i]+5000*sweep = 5000*d)
          /\ (i < 5 => owner.refund[i]+5000*sweep = 5000*d)

Paid == phase = "Succeeded" /\ owner.refund[5] > 0
NeverSurplus == ~(Paid /\ owner.live /\ Raised = 24 /\ owner.accepted[1] < owner.deposits[1]
                     /\ owner.accepted[5] < owner.deposits[5])
NeverAborted == ~(Paid /\ ~owner.live /\ Raised < 6 /\ owner.refund[5] = 5000*owner.deposits[5])
NeverRefused == ~(phase = "Succeeded" /\ owner.accounted /\ owner.refund[5] = 0)

TraceSteps == <<"Transfer", "Done">>
Matches(o) ==
    /\ o.step = task.name
    /\ <<o.d1,o.d2,o.d3,o.d4,o.d5>> = owner.deposits
    /\ <<o.b1,o.b2,o.b3,o.b4,o.b5>> = owner.accepted
    /\ <<o.n1,o.n2,o.n3,o.n4,o.n5>> = owner.registered
    /\ <<o.s1,o.s2,o.s3,o.s4,o.s5>> = owner.swept
    /\ <<o.r1,o.r2,o.r3,o.r4,o.r5>> = owner.refund
    /\ o.neurons = IF owner.live THEN Count ELSE 0
    /\ o.settled = o.neurons /\ o.buyers = Count
    /\ o.raised = Raised /\ o.allocated = S!Total(owner.allocated)
    /\ o.treasury = owner.treasury /\ o.live = owner.live
    /\ o.sale = IF owner.live THEN "Live" ELSE "Aborted"
    /\ o.held = owner.held /\ o.gross = owner.gross
    /\ o.escrow = IF owner.posted THEN 0 ELSE owner.gross
    /\ o.credit = IF owner.posted THEN owner.gross-1 ELSE 0
    /\ IF o.step = "Transfer"
       THEN o.status = "Pending" /\ ~o.confirmed /\ owner.authorized /\ ~owner.accounted
       ELSE o.status = "Confirmed" /\ o.confirmed /\ Paid
=============================================================================
