------------------------------- MODULE Swap -------------------------------
EXTENDS ICRules, ICClock, FiniteSets
CONSTANT TrustQuote

\* Amounts denote gross debits including fees. This projection starts with
\* verified inventory and two prefunded, isolated ICP subaccounts. A late
\* callback is possible even if the deposit was initiated before closing.
Buyers == 1..2
Cap == 6
Goal == 5
MinBuyers == 2
PerBuyer == 5
MinBid == 2
Pool == 31
Fee == 1
End == 1
Zero == <<0,0>>
Sum(a) == a[1]+a[2]
Min(a,b) == IF a < b THEN a ELSE b
VARIABLES deposits, clock, quote, accepted, phase, late, stake, swept, refund, neurons
vars == <<deposits, clock, quote, accepted, phase, late, stake, swept, refund, neurons>>
Raised == Sum(accepted)
Participants == {i \in Buyers : accepted[i] > 0}
Enough == Raised >= Goal /\ Cardinality(Participants) >= MinBuyers
Due == ~Live(clock,"swap",End) \/ Raised >= Cap
Winning == phase \in {"Committed","Live"}
Price(i) == IF Winning THEN (Pool*accepted[i]) \div Raised ELSE 0
Owed(i) == IF Winning THEN accepted[i] ELSE 0

Init ==
    /\ deposits \in {<<2,2>>, <<2,3>>, <<5,4>>, <<3,5>>, <<1,5>>, <<6,3>>}
    /\ clock = Start({"swap"},0) /\ phase = "Open" /\ late = FALSE
    /\ quote = Zero /\ accepted = Zero /\ stake = Zero
    /\ swept = Zero /\ refund = Zero /\ neurons = Zero

Deadline ==
    /\ Live(clock,"swap",End) /\ clock' = Advance(clock,"swap",End)
    /\ UNCHANGED <<deposits, quote, accepted, phase, late, stake, swept, refund, neurons>>

\* Only i can initiate a read of i's escrow. A quote is not a reservation.
Begin(i) ==
    /\ phase = "Open" /\ ~Due /\ quote[i] = 0 /\ accepted[i] = 0
    /\ quote' = [quote EXCEPT ![i] = Min(PerBuyer,Cap-Raised)]
    /\ UNCHANGED <<deposits, clock, accepted, phase, late, stake, swept, refund, neurons>>

Confirm(i) ==
    /\ quote[i] > 0
    /\ LET room == IF TrustQuote \/ Raised >= Cap THEN quote[i] ELSE Cap-Raised
           bid == Min(deposits[i],Min(room,quote[i]))
           live == phase = "Open" /\ ~Due
           ok == live /\ bid >= MinBid
       IN /\ accepted' = Commit(accepted,[accepted EXCEPT ![i] = bid],ok,TRUE)
          /\ late' = (late \/ ~live)
    /\ quote' = [quote EXCEPT ![i] = 0]
    /\ UNCHANGED <<deposits, clock, phase, stake, swept, refund, neurons>>

Close ==
    /\ phase = "Open" /\ Due
    /\ phase' = IF Enough THEN "Committed" ELSE "Aborted"
    /\ UNCHANGED <<deposits, clock, quote, accepted, late, stake, swept, refund, neurons>>

\* Each completion denotes a confirmed, unique receipt. Transfer.tla
\* expands a payout. An uncertain operation can stutter indefinitely.
Fund(i) ==
    /\ phase = "Committed" /\ i \in Participants /\ stake[i] = 0
    /\ stake' = [stake EXCEPT ![i] = Price(i) - Fee]
    /\ UNCHANGED <<deposits, clock, quote, accepted, phase, late, swept, refund, neurons>>

\* The authenticated sale supplies a buyer and amount from its frozen book.
\* Record only the exact stake in that buyer's isolated staking account.
\* One ID per buyer. A retry of an identical record returns the same result.
Register(i) ==
    /\ phase = "Committed" /\ i \in Participants
    /\ stake[i] = Price(i) - Fee /\ stake[i] >= 3 /\ neurons[i] = 0
    /\ neurons' = [neurons EXCEPT ![i] = stake[i]]
    /\ UNCHANGED <<deposits, clock, quote, accepted, phase, late, stake, swept, refund>>

Sweep(i) ==
    /\ phase = "Committed" /\ neurons[i] > 0 /\ swept[i] = 0
    /\ swept' = [swept EXCEPT ![i] = accepted[i]]
    /\ UNCHANGED <<deposits, clock, quote, accepted, phase, late, stake, refund, neurons>>

\* Abort returns each escrow. On success, refund only the surplus after
\* that buyer's sweep. Balances <= fee remain claimable after a top-up.
Refund(i) ==
    /\ phase # "Open" /\ swept[i] = Owed(i) /\ refund[i] = 0
    /\ deposits[i] > swept[i] + Fee
    /\ refund' = [refund EXCEPT ![i] = deposits[i] - swept[i]]
    /\ UNCHANGED <<deposits, clock, quote, accepted, phase, late, stake, swept, neurons>>

Activate ==
    /\ phase = "Committed" /\ swept = accepted
    /\ phase' = "Live"
    /\ UNCHANGED <<deposits, clock, quote, accepted, late, stake, swept, refund, neurons>>

Next == Deadline \/ Close \/ Activate
     \/ (\E i \in Buyers : Begin(i) \/ Confirm(i) \/ Fund(i) \/ Register(i) \/ Sweep(i) \/ Refund(i))
     \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

SaleSafe ==
    /\ Raised <= Cap
    /\ (phase # "Open" => Due /\ (Winning <=> Enough))
    /\ (phase \in {"Open","Aborted"} => stake = Zero /\ swept = Zero)
    /\ (phase = "Open" => refund = Zero)
    /\ (phase = "Live" => {i \in Buyers : neurons[i] > 0} = Participants)
    /\ (phase = "Live" => swept = accepted /\ Sum(stake)+Fee*Cardinality(Participants) <= Pool)
    /\ \A i \in Buyers :
        /\ accepted[i] <= deposits[i] /\ accepted[i] \in ({0} \cup MinBid..PerBuyer)
        /\ swept[i] + refund[i] <= deposits[i]
        /\ (refund[i] > 0 => refund[i] + Owed(i) = deposits[i] /\ refund[i] > Fee)
        /\ (neurons[i] > 0 => Winning /\ neurons[i] = stake[i] /\ neurons[i] >= 3)
        /\ (swept[i] > 0 => neurons[i] > 0 /\ swept[i] = accepted[i])
        /\ (stake[i] > 0 => Winning /\ i \in Participants
              /\ (stake[i]+Fee)*Raised <= Pool*accepted[i]
              /\ (stake[i]+Fee+1)*Raised > Pool*accepted[i])

NeverUnregistered == ~(phase = "Committed" /\ stake[1] > 0 /\ neurons[1] = 0 /\ swept[1] = 0)
NeverLive == ~(phase = "Live" /\ Raised = Goal)
NeverCapped == ~(phase = "Live" /\ Raised = Cap /\ refund[2] > 0)
NeverRefunded == ~(phase = "Aborted" /\ Raised = 4 /\ refund = deposits)
NeverTooFew == ~(phase = "Aborted" /\ Raised = Goal /\ refund[2] > 0)
NeverLate == ~(late /\ phase = "Aborted" /\ refund = deposits)
=============================================================================
