----------------------------- MODULE ExitLedger -----------------------------
EXTENDS Naturals
\* Standalone projection for one admitted payout. The separate fee payment
\* has already settled. One extra deposit is outside the cached entitlement.
\* A ledger debit and the DAO's evidence for it may arrive on different turns.
Initial(first) ==
    {[stake |-> 1600000000, vault |-> 1610000000, gain |-> 0,
      debits |-> 0, sends |-> 1, evidence |-> "None", council |-> 1, funds |-> 1,
      hold |-> TRUE, paid |-> FALSE]}

\* One immutable transfer identity. A ledger duplicate returns the same
\* effect. Ledgers that do not honor this contract are outside the model.
Debit(a) ==
    IF a.debits = 1 THEN a
    ELSE [a EXCEPT !.debits = @ + 1, !.vault = @ - 1600000000,
                   !.gain = @ + 1599990000]
PaidReply(a) == [Debit(a) EXCEPT !.evidence = "Exact"]
Resend(a) == [PaidReply(a) EXCEPT !.sends = @ + 1]
HistoryReply(a) == [PaidReply(a) EXCEPT !.funds = 0]
Refusal(a) == [a EXCEPT !.evidence = "Declined"]
Post(a) ==
    [a EXCEPT !.hold = FALSE, !.council = 0, !.funds = 0,
              !.paid = a.evidence = "Exact",
              !.stake = IF a.evidence = "Exact" THEN 0 ELSE @]

\* A Takt handler can return Ok with a business refusal. The first call
\* may do so only before a timeout. Recovery needs positive evidence.
\* A verified history lookup closes the funds hold before local accounting.
Advance(a,b,c) ==
    CASE b.name = "Transfer" /\ c.phase = "Received" /\ b.phase # "Received"
         /\ c.result = "Ok" ->
             IF b.phase = "Blocked"
             THEN {Resend(a), HistoryReply(a)}
             ELSE IF b.phase = "Overdue" THEN {PaidReply(a)}
                  ELSE {PaidReply(a), Refusal(a)}
      [] b.name = "Transfer" /\ c.phase = "Blocked" /\ b.phase # "Blocked" ->
             {a, Debit(a)}
      [] b.name = "Account" /\ b.phase = "Ready"
         /\ c.phase = "Received" /\ c.result = "Ok" -> {Post(a)}
      [] OTHER -> {a}
=============================================================================
