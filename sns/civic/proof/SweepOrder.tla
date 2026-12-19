------------------------------ MODULE SweepOrder ----------------------------
EXTENDS Swap
CONSTANT EarlySweep

\* Reuse the sale projection. A deliberate fault bypasses registration
\* while preserving the buyer, raise, stake, gross debit and all other rows.
Bypass(i) ==
    /\ phase = "Committed" /\ i \in Participants
    /\ stake[i] > 0 /\ neurons[i] = 0 /\ swept[i] = 0
    /\ swept' = [swept EXCEPT ![i] = accepted[i]]
    /\ UNCHANGED <<deposits, clock, quote, accepted, phase, late, stake, refund, neurons>>
OrderNext == Next \/ (EarlySweep /\ (\E i \in Buyers : Bypass(i)))
OrderSpec == Init /\ [][OrderNext]_vars

SweepAfterStake ==
    \A i \in Buyers : swept[i] > 0 =>
        /\ i \in Participants /\ Winning /\ swept[i] = accepted[i]
        /\ neurons[i] = stake[i] /\ neurons[i] > 0
        /\ stake[i] + Fee = Price(i)
NeverAuthorized == ~(phase = "Committed" /\ neurons[1] > 0 /\ swept[1] = 0)
NeverSwept == ~(phase = "Committed" /\ neurons[1] > 0 /\ swept[1] > 0)
=============================================================================
