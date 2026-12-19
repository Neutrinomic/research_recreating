--------------------------- MODULE JourneyExit ---------------------------
EXTENDS Integers
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES initial, phase, proposal, otherOpen, stake, debt, vault, owner, treasury
vars == <<initial, phase, proposal, otherOpen, stake, debt, vault, owner, treasury>>

\* One unit is one CIV ledger fee. A late deposit is excluded from stake.
CIV == 10000
Minimum == 10 * CIV
Surplus == CIV
Init ==
    /\ initial \in {Minimum, 100 * CIV}
    /\ phase = "Locked" /\ proposal = "Held" /\ otherOpen = TRUE
    /\ stake = initial /\ debt = 0 /\ vault = initial + Surplus
    /\ owner = 0 /\ treasury = 0

Move(p) ==
    /\ phase' = p
    /\ UNCHANGED <<initial, proposal, otherOpen, stake, debt, vault, owner, treasury>>
ClockAndLock ==
    \/ /\ phase = "Locked" /\ Move("Dissolving")
    \/ /\ phase = "Dissolving" /\ Move("Stopped")
    \/ /\ phase = "Stopped" /\ Move("Restarted")
    \/ /\ phase \in {"Dissolving", "Restarted"} /\ Move("Unlocked")

\* An earlier proposal may need public finalization even after unlock.
Decide ==
    /\ proposal = "Held" /\ proposal' \in {"Adopted", "Rejected"}
    /\ debt' = IF proposal' = "Rejected" THEN CIV ELSE 0
    /\ UNCHANGED <<initial, phase, otherOpen, stake, vault, owner, treasury>>
OtherPoll ==
    /\ otherOpen /\ otherOpen' = FALSE
    /\ UNCHANGED <<initial, phase, proposal, stake, debt, vault, owner, treasury>>

\* A minimum voting stake is not a minimum withdrawal. After collecting
\* fees the withdrawal lock belongs to this same owner's paired payment.
Submit ==
    /\ phase \in {"Unlocked", "Paired"} /\ proposal # "Held"
    /\ stake - debt > 1
    /\ (Fault # "VotingMinimum" \/ stake - debt >= Minimum)
    /\ (Fault # "BusyPair" \/ phase # "Paired")
    /\ Move(IF debt > 0 THEN "Fees" ELSE "Payout")

\* Separate each ledger effect from observation of its exact receipt.
\* A missing reply or local trap can stutter in either state.
Transfer ==
    /\ phase \in {"Fees", "Payout", "Refund"}
    /\ phase' = CASE phase = "Fees" -> "FeesSent"
                  [] phase = "Payout" -> "PayoutSent" [] OTHER -> "RefundSent"
    /\ LET gross == CASE phase = "Fees" -> debt
                      [] phase = "Payout" -> stake [] OTHER -> vault
       IN /\ vault' = vault - gross
          /\ owner' = owner + (IF phase = "Fees" THEN 0 ELSE gross - 1)
          /\ treasury' = treasury + (IF phase = "Fees" THEN gross - 1 ELSE 0)
    /\ UNCHANGED <<initial, proposal, otherOpen, stake, debt>>
Receipt ==
    /\ phase \in {"FeesSent", "PayoutSent", "RefundSent"}
    /\ LET next == CASE phase = "FeesSent" -> "Paired"
                     [] phase = "PayoutSent" -> "Paid" [] OTHER -> "Refunded"
       IN \E fits \in BOOLEAN :
          /\ phase' = IC!Commit(phase, next, TRUE, fits)
          /\ stake' = IC!Commit(stake, IF phase = "FeesSent" THEN stake - debt ELSE 0, TRUE, fits)
          /\ debt' = IC!Commit(debt, 0, TRUE, fits)
    /\ UNCHANGED <<initial, proposal, otherOpen, vault, owner, treasury>>

Continue == ClockAndLock \/ Decide \/ Submit \/ Transfer \/ Receipt
            \/ (phase = "Paid" /\ vault > 1 /\ Move("Refund"))
Next == Continue \/ OtherPoll \/ UNCHANGED vars
\* The journey has no cycle of changing steps. Weak fairness assumes
\* callers keep trying, time advances, the queue has room and ledger
\* evidence eventually arrives. OtherPoll has no fairness requirement.
Spec == Init /\ [][Next]_vars /\ WF_vars(Continue /\ (Fault # "NoEvidence" \/ phase # "FeesSent"))
JourneyExitOpen ==
    /\ (phase = "Refunded" \/ ENABLED Continue)
    /\ vault >= 0 /\ debt >= 0
    /\ (phase = "Refunded" =>
        /\ owner = initial + Surplus - 2 - (IF proposal = "Rejected" THEN CIV ELSE 0)
        /\ treasury = (IF proposal = "Rejected" THEN CIV - 1 ELSE 0)
        /\ stake = 0 /\ vault = 0)
EventuallyRefunded == <> (phase = "Refunded")
NeverRestarted == phase # "Restarted"
NeverWaiting == ~(phase = "Unlocked" /\ proposal = "Held")
NeverUncertainFee == ~(phase = "FeesSent" /\ treasury > 0 /\ debt = CIV)
NeverSmallReturn == ~(phase = "Refunded" /\ initial = Minimum /\ proposal = "Rejected" /\ otherOpen)
NeverLargeReturn == ~(phase = "Refunded" /\ initial > Minimum /\ proposal = "Adopted")
==========================================================================
