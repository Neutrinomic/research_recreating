---------------------------- MODULE LaunchVote ----------------------------
EXTENDS Naturals, Sequences
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES bids, sale, poll, grant, event
vars == <<bids, sale, poll, grant, event>>

\* Three fixed confirmations, in order, of 6, 3 and 2 ICP. Use whole ICP
\* for pricing, 500 e8s per ICP accounting unit and 10,000 e8s per CIV
\* allocation unit. One voting power unit is 1,250 e8s. The 1-year lock
\* therefore multiplies stake by 9 exactly. All registrations and submission
\* occur at age zero. No fees are owed at submission.
Owners == 1..3
Deposited == <<6,3,2>>
Icp == 200000
Fee == 20
Cap == 9
Pool == 1800000
Min(a,b) == IF a < b THEN a ELSE b
Sum(a) == a[1] + a[2] + a[3]
Raised == Sum(bids)
Zero == <<0,0,0>>
Init ==
    /\ bids = Zero
    /\ sale = [vault |-> Zero, seats |-> <<>>, swept |-> Zero, refund |-> Zero,
               opening |-> 0]
    /\ poll = [stage |-> "Idle", snapshot |-> Zero, extended |-> FALSE,
               weights |-> Zero, votes |-> Zero]
    /\ grant = [held |-> 0, credit |-> 0, spent |-> 0]
    /\ event = "Init"

Bid(i) ==
    /\ bids[i] = 0 /\ (IF i = 1 THEN TRUE ELSE bids[i-1] > 0)
    /\ bids' = [bids EXCEPT ![i] = Min(Min(Deposited[i], 5), Cap - Raised)]
    /\ event' = "Bid" /\ UNCHANGED <<sale, poll, grant>>

\* Each completed ledger step represents one authenticated receipt. The
\* register order is independent of confirmation order. The neuron ID is
\* its one-based position in seats. Owner keys index every other field.
Registered(i) == \E id \in DOMAIN sale.seats : sale.seats[id] = i
Fund(i) ==
    /\ Raised = Cap /\ sale.vault[i] = 0
    /\ sale' = [sale EXCEPT !.vault[i] = (Pool * bids[i]) \div Raised - 1]
    /\ event' = "Fund" /\ UNCHANGED <<bids, poll, grant>>
Register(i) ==
    /\ sale.vault[i] > 0 /\ ~Registered(i)
    /\ sale' = [sale EXCEPT !.seats = Append(@, i)]
    /\ event' = "Register" /\ UNCHANGED <<bids, poll, grant>>
Sweep(i) ==
    /\ Registered(i) /\ sale.swept[i] = 0
    /\ sale' = [sale EXCEPT !.swept[i] = bids[i] * Icp - Fee]
    /\ event' = "Sweep" /\ UNCHANGED <<bids, poll, grant>>
Refund(i) ==
    /\ sale.swept[i] > 0 /\ Deposited[i] > bids[i] /\ sale.refund[i] = 0
    /\ sale' = [sale EXCEPT !.refund[i] = (Deposited[i] - bids[i]) * Icp - Fee]
    /\ event' = "Refund" /\ UNCHANGED <<bids, poll, grant>>
Launch ==
    /\ sale.opening = 0 /\ \A i \in Owners : sale.swept[i] > 0
    /\ sale' = [sale EXCEPT !.opening = IF Fault = "Gross" THEN Raised * Icp
                                       ELSE Sum(sale.swept)]
    /\ event' = "Live" /\ UNCHANGED <<bids, poll, grant>>

\* A grant for 5% of net proceeds. Owner one proposes. The smallest owner
\* can extend to eight years after submission, before the one-page scan.
Submit ==
    /\ sale.opening # 0 /\ poll.stage = "Idle"
    /\ poll' = [poll EXCEPT !.stage = "Building", !.snapshot = sale.vault]
    /\ event' = "Submit" /\ UNCHANGED <<bids, sale, grant>>
Extend ==
    /\ poll.stage = "Building" /\ ~poll.extended
    /\ poll' = [poll EXCEPT !.extended = TRUE]
    /\ event' = "Extend" /\ UNCHANGED <<bids, sale, grant>>
Weight(i) ==
    LET key == IF Fault = "Rank" THEN sale.seats[i] ELSE i
        bonus == IF Fault = "Current" /\ poll.extended /\ i = 3 THEN 16 ELSE 9
    IN poll.snapshot[key] * bonus
Publish ==
    /\ poll.stage = "Building"
    /\ poll' = [poll EXCEPT !.stage = "Open", !.votes[1] = 1,
                !.weights = [i \in Owners |-> Weight(i)]]
    /\ event' = "Publish" /\ UNCHANGED <<bids, sale, grant>>
Vote(i,v) ==
    /\ poll.stage = "Open" /\ poll.votes[i] = 0
    /\ poll' = [poll EXCEPT !.votes[i] = v]
    /\ event' = "Vote" /\ UNCHANGED <<bids, sale, grant>>
Total(v) == Sum([i \in Owners |-> IF poll.votes[i] = v THEN poll.weights[i] ELSE 0])
Pass == /\ Total(1) * 100 > (Total(1) + Total(2)) * 67
        /\ Total(1) * 100 >= Sum(poll.weights) * 20
        /\ (poll.votes[2] = 1 \/ poll.votes[3] = 1)
Close ==
    /\ poll.stage = "Open"
    /\ poll' = [poll EXCEPT !.stage = IF Pass THEN "Adopted" ELSE "Rejected"]
    /\ event' = "Close" /\ UNCHANGED <<bids, sale, grant>>

\* Suppress clocks. Close represents a full vote and Reserve a call after
\* the timelock. A committed transfer can outlive a trapped accounting turn.
Reserve ==
    /\ poll.stage = "Adopted" /\ grant.held = 0 /\ grant.spent = 0
    /\ grant' = [grant EXCEPT !.held = sale.opening \div 20]
    /\ event' = "Reserve" /\ UNCHANGED <<bids, sale, poll>>
Credit ==
    /\ grant.held > 0 /\ grant.credit = 0
    /\ grant' = [grant EXCEPT !.credit = grant.held - Fee]
    /\ event' = "Credit" /\ UNCHANGED <<bids, sale, poll>>
Account ==
    /\ grant.held > 0 /\ grant.credit > 0
    /\ \E ok \in BOOLEAN :
        /\ grant' = IC!Commit(grant, [grant EXCEPT !.held = 0, !.spent = grant.held], ok, TRUE)
        /\ event' = IF ok THEN "Paid" ELSE "Trap"
    /\ UNCHANGED <<bids, sale, poll>>
Next == \/ \E i \in Owners : Bid(i) \/ Fund(i) \/ Register(i) \/ Sweep(i) \/ Refund(i)
                         \/ (\E v \in 1..2 : Vote(i,v))
        \/ Launch \/ Submit \/ Extend \/ Publish \/ Close \/ Reserve \/ Credit \/ Account
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Independent expected owner allocations and outcome table. Owner one
\* plus three have under 67% if two votes No. Owner one alone cannot pass.
Expected == <<5,3,1>>
Stake == <<999999,599999,199999>>
Proceeds == 1799940
Approved == poll.votes[2] = 1 \/ (poll.votes[2] = 0 /\ poll.votes[3] = 1)
LaunchVoteSafe ==
    /\ \A i \in Owners :
        /\ bids[i] \in {0, Expected[i]}
        /\ (sale.vault[i] # 0 => bids = Expected /\ sale.vault[i] = Stake[i])
        /\ (Registered(i) => sale.vault[i] = Stake[i])
        /\ (sale.swept[i] # 0 => Registered(i) /\ sale.swept[i] + Fee = Expected[i] * Icp)
        /\ (sale.refund[i] # 0 => sale.swept[i] > 0 /\
                sale.refund[i] + sale.swept[i] + 2 * Fee = Deposited[i] * Icp)
    /\ (sale.opening # 0 => sale.opening = Proceeds /\ Sum(sale.swept) = Proceeds)
    /\ (poll.stage # "Idle" => sale.opening = Proceeds /\ poll.snapshot = Stake)
    /\ (poll.stage \in {"Open", "Adopted", "Rejected"} =>
          poll.votes[1] = 1 /\ poll.weights = <<8999991,5399991,1799991>>)
    /\ (poll.stage = "Adopted" => Approved)
    /\ (poll.stage = "Rejected" => ~Approved)
    /\ (grant.held + grant.spent > 0 =>
           poll.stage = "Adopted" /\ grant.held + grant.spent = 89997)
    /\ (grant.credit > 0 => grant.credit + Fee = grant.held + grant.spent)
    /\ (grant.spent > 0 => grant.credit = 89977)
NeverClipped == ~(event = "Bid" /\ bids = Expected)
NeverReordered == ~(event = "Publish" /\ sale.seats = <<3,1,2>> /\ poll.extended)
NeverRejected == ~(poll.stage = "Rejected" /\ poll.votes = <<1,2,1>>)
NeverSingle == ~(poll.stage = "Rejected" /\ poll.votes = <<1,0,0>>)
NeverHeld == ~(event = "Trap" /\ grant.held > 0 /\ grant.credit > 0)
NeverPaid == ~(event = "Paid" /\ poll.extended /\ poll.votes = <<1,1,2>>
                /\ sale.seats = <<3,1,2>> /\ sale.refund = <<199980,0,199980>>)
============================================================================
