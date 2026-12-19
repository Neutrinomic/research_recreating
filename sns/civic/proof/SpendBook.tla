------------------------------ MODULE SpendBook ------------------------------
EXTENDS Naturals
\* Project the second adopted grant into one Takt execution. A unit is 5%
\* of the opening CIV allocation. Day 2 is the first dispatch day, day 9
\* is the exclusive cutoff. The prior confirmed grant ages out on day 9.
\* Reserve and authorize precede the debit. The adapter checks admission
\* and competing calls independently. Other grants cannot take this hold.
Initial(first) ==
    {[day |-> 2, sent |-> 0, cash |-> 19, free |-> 18, held |-> 1,
      credit |-> 0, evidence |-> "None", charged |-> 0]}

\* A physical effect may survive a lost reply. A matching receipt always
\* refers to that same payment. This assumes ledger deduplication.
Credit(a) == [a EXCEPT !.credit = 1, !.cash = 18]
Receipt(a) == [Credit(a) EXCEPT !.evidence = "Block"]
Decline(a) == [a EXCEPT !.evidence = "Refused"]
Account(a) ==
    IF a.evidence = "Block"
    THEN [a EXCEPT !.held = 0, !.charged = 1]
    ELSE [a EXCEPT !.held = 0, !.free = @ + 1]

Advance(a, b, c) ==
    CASE b.name = "Transfer" /\ b.phase = "Queued" /\ c.phase = "Handling" ->
             {[a EXCEPT !.sent = a.day]}
      [] b.name = "Transfer" /\ b.phase # "Blocked" /\ c.phase = "Blocked" ->
             {a, Credit(a)}
      \* The public resume guard can reject a resend at the cutoff while
      \* the same execution remains blocked. Project that observable denial
      \* onto an unsafe retry. Internal guard order is not represented.
      [] b.name = "Transfer" /\ b.phase = "Blocked" /\ c.phase = "Blocked"
         /\ c.retry = "UnsafeRetry" ->
             {a, [a EXCEPT !.day = 9]}
      [] b.name = "Transfer" /\ b.phase # "Received"
         /\ c.phase = "Received" /\ c.result = "Ok" ->
             IF a.credit = 1 \/ b.phase \in {"Blocked", "Overdue"}
             THEN {Receipt(a)} ELSE {Receipt(a), Decline(a)}
      [] b.name = "Account" /\ b.phase = "Ready"
         /\ c.phase = "Received" /\ c.result = "Ok" ->
             {Account(a)}
      [] OTHER -> {a}
=============================================================================
