--------------------------- MODULE Activation ---------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES pool, transfer, credit, swap, calls, replies, council, lost, event
vars == <<pool, transfer, credit, swap, calls, replies, council, lost, event>>

\* Three equal, confirmed bids after the deadline. The three buyers already
\* have their exact neurons and ICP sweep receipts. Each residual CIV unit
\* and fee is one atomic unit. ICP is counted in units of its own fee.
Count == 3
Bid == 10000
Raised == Count * Bid
Net == Raised - Count
Fee == 1
Gross == (pool * Bid) \div Raised
Residue == pool - Count * Gross
Due == Residue > Fee
Tuple == <<Count, Net>>
Empty == <<0,0>>

Init ==
    /\ pool \in 30..32
    /\ transfer = "None" /\ credit = 0
    /\ swap = "Committed" /\ calls = 0 /\ replies = 0
    /\ council = [terms |-> Empty, writes |-> 0]
    /\ lost = FALSE /\ event = "Settled"

\* Repeated public launch calls return the single pending payment. The
\* external debit can already have committed while no receipt is available.
Pay ==
    /\ Due /\ transfer = "None" /\ swap = "Committed"
    /\ transfer' = "Held" /\ event' = "Admitted"
    /\ UNCHANGED <<pool, credit, swap, calls, replies, council, lost>>
Pending ==
    /\ transfer = "Held" /\ event' = "Pending"
    /\ UNCHANGED <<pool, transfer, credit, swap, calls, replies, council, lost>>
Post ==
    /\ transfer = "Held" /\ credit = 0
    /\ credit' = Residue - Fee /\ event' = "Posted"
    /\ UNCHANGED <<pool, transfer, swap, calls, replies, council, lost>>
Account ==
    /\ transfer = "Held" /\ credit > 0
    /\ transfer' = "Paid" /\ event' = "Accounted"
    /\ UNCHANGED <<pool, credit, swap, calls, replies, council, lost>>

\* Up to two identical calls may overlap. The activation intent outlives
\* either call, even if the peer is unreachable or its reply traps.
Send ==
    /\ swap # "Live" /\ calls + replies < 2
    /\ (Fault = "SkipResidue" \/ ~Due \/ transfer = "Paid")
    /\ swap' = "Activating" /\ calls' = calls + 1 /\ event' = "Sent"
    /\ UNCHANGED <<pool, transfer, credit, replies, council, lost>>
Unavailable ==
    /\ calls > 0 /\ calls' = calls - 1 /\ event' = "Unavailable"
    /\ UNCHANGED <<pool, transfer, credit, swap, replies, council, lost>>
Matches(request) ==
    /\ request[1] = council.terms[1]
    /\ (Fault = "IgnoreNet" \/ request[2] = council.terms[2])
Activate ==
    /\ (council.terms = Empty \/ Matches(Tuple))
    /\ calls > 0 /\ calls' = calls - 1 /\ replies' = replies + 1
    /\ LET fresh == council.terms = Empty
           next == [terms |-> Tuple, writes |-> council.writes + 1]
       IN /\ council' = IF fresh \/ Fault = "RepeatWrite" THEN next ELSE council
          /\ event' = IF fresh THEN "Activated" ELSE "Duplicate"
    /\ UNCHANGED <<pool, transfer, credit, swap, lost>>
\* After activation the same sender cannot substitute a different tuple.
Probe ==
    /\ council.terms # Empty
    /\ \E request \in {<<Count, Net-1>>, <<Count-1, Net>>} :
         /\ event' = IF Matches(request) THEN "Reused" ELSE "Conflict"
    /\ UNCHANGED <<pool, transfer, credit, swap, calls, replies, council, lost>>
Reply ==
    /\ replies > 0 /\ replies' = replies - 1
    /\ \E ok \in BOOLEAN :
         /\ swap' = IC!Commit(swap, "Live", ok, TRUE)
         /\ lost' = (lost \/ (~ok /\ swap = "Activating" /\ replies + calls = 1))
         /\ event' = IF ~ok THEN "Lost" ELSE IF swap = "Live" THEN "Late" ELSE "Closed"
    /\ UNCHANGED <<pool, transfer, credit, calls, council>>

Next == Pay \/ Pending \/ Post \/ Account \/ Send \/ Unavailable
     \/ Activate \/ Probe \/ Reply \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

ActivationSafe ==
    /\ Residue \in 0..(Count-1)
    /\ (transfer # "None" => Due)
    /\ (credit > 0 => transfer # "None" /\ credit + Fee = Residue)
    /\ (transfer = "Paid" => credit > 0)
    /\ (swap # "Committed" => ~Due \/ transfer = "Paid")
    /\ (calls + replies > 0 => swap # "Committed")
    /\ (council.terms # Empty => swap # "Committed" /\ council.terms = Tuple)
    /\ council.writes = (IF council.terms = Empty THEN 0 ELSE 1)
    /\ (swap = "Live" \/ replies > 0 => council.terms = Tuple)
    /\ event # "Reused"

NeverExact == ~(swap = "Live" /\ Residue = 0)
NeverDust == ~(swap = "Live" /\ Residue = Fee /\ transfer = "None")
NeverHeld == ~(event = "Pending" /\ credit > 0 /\ swap = "Committed")
NeverUnavailable == ~(event = "Unavailable" /\ swap = "Activating" /\ council.terms = Empty)
NeverSplit == ~(event = "Lost" /\ swap = "Activating" /\ council.terms = Tuple /\ Due)
NeverRecovered == ~(lost /\ transfer = "Paid" /\ event = "Closed" /\ council.writes = 1)
NeverConcurrent == ~(event = "Late" /\ swap = "Live" /\ council.writes = 1)
NeverConflict == ~(event = "Conflict" /\ swap = "Activating")
=========================================================================
