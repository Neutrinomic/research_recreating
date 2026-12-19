------------------------------ MODULE SaleBook ------------------------------
EXTENDS Naturals, Sequences

\* Two concrete installed sale prefixes ending with a refund to buyer five.
\* Use half-ICP lots, 1,000-CIV allocations and 10,000-e8s fee units.
\* Every scaling division is checked for an exact remainder in the adapter.
\* A prefix is a projection of settled receipts, not an atomic IC transition.
\* Swap.tla covers interleavings. Only the last payment runs in this model.
Deposits == {<<8,6,6,3,5>>, <<1,1,1,1,1>>}
Buyers == 1..5
Total(x) == x[1] + x[2] + x[3] + x[4] + x[5]
Least(x,y) == IF x < y THEN x ELSE y
Admit(a,d,i) == [a EXCEPT ![i] = Least(Least(d[i],6),24-Total(a))]
Zero == <<0,0,0,0,0>>
Frozen(d) == Admit(Admit(Admit(Admit(Admit(Zero,d,1),d,2),d,3),d,4),d,5)

Book(d) ==
    LET bids == Frozen(d)
        raised == Total(bids)
        won == raised >= 6 /\ Len(bids) >= 3
        swept == IF won THEN bids ELSE Zero
        grants == [i \in Buyers |-> (1000*swept[i]) \div raised]
        due == [i \in Buyers |-> 5000*(d[i]-swept[i])]
        paid == [due EXCEPT ![5] = 0]
    IN [deposits |-> d, accepted |-> bids, allocated |-> grants, registered |-> grants,
        swept |-> swept, live |-> won, treasury |-> IF won THEN raised*5000-5 ELSE 0,
        refund |-> paid, held |-> due[5], gross |-> due[5], posted |-> FALSE, receipt |-> FALSE,
        authorized |-> FALSE, accounted |-> FALSE]

Initial(view) == {Book(d) : d \in Deposits}
\* The local account commit requires the ledger result. Both a paid and a
\* declined transfer can finish this Takt graph. An unresolved reply leaves
\* the reservation intact. A debit can precede callback delivery.
Advance(a,b,c) ==
    IF b.name = "Transfer" /\ c.phase = "Suspended" THEN {a, [a EXCEPT !.posted = TRUE]}
    ELSE IF b.node \in b.committed \/ b.node \notin c.committed THEN {a}
    ELSE CASE b.name = "Authorize" -> {[a EXCEPT !.authorized = TRUE]}
           [] b.name = "Transfer" ->
                LET paid == [a EXCEPT !.posted = TRUE, !.receipt = TRUE]
                IN IF a.posted THEN {paid} ELSE {a, paid}
           [] b.name = "Account" -> {[a EXCEPT !.accounted = TRUE, !.held = 0,
                                     !.refund[5] = IF a.receipt THEN a.gross ELSE 0]}
           [] OTHER -> {a}
=============================================================================
