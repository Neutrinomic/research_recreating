------------------------------ MODULE Creator ------------------------------
EXTENDS Naturals, ICRules
CONSTANT CurrentRefund, SkipReady, SkipApproval
VARIABLES stage, price, ready, pinned, approved, paid, returned, consumed, bad
vars == <<stage, price, ready, pinned, approved, paid, returned, consumed, bad>>
Init == /\ stage = "New" /\ price = 3 /\ ready \in BOOLEAN /\ pinned = TRUE
        /\ approved = FALSE /\ paid = 0 /\ returned = 0 /\ consumed = FALSE /\ bad = FALSE
Review == /\ pinned /\ ~approved /\ approved' = TRUE
          /\ UNCHANGED <<stage, price, ready, pinned, paid, returned, consumed, bad>>
Change == /\ pinned /\ pinned' = FALSE
          /\ UNCHANGED <<stage, price, ready, approved, paid, returned, consumed, bad>>
Disable == /\ ready /\ ready' = FALSE /\ price' = 5
           /\ UNCHANGED <<stage, pinned, approved, paid, returned, consumed, bad>>
Send(from, to) ==
  /\ Dispatched(TRUE, 0, (approved \/ SkipApproval) /\ pinned, TRUE)
  /\ stage = from /\ (ready \/ SkipReady)
  /\ stage' = to /\ approved' = FALSE /\ bad' = (~ready \/ ~approved)
  /\ paid' = IF from = "Funded" THEN price ELSE paid
  /\ consumed' = (consumed \/ to = "Active")
  /\ UNCHANGED <<price, ready, pinned, returned>>
Return ==
  /\ approved /\ pinned /\ stage = "Issued" /\ stage' = "Returned"
  /\ approved' = FALSE /\ returned' = IF CurrentRefund THEN price ELSE paid
  /\ UNCHANGED <<price, ready, pinned, paid, consumed, bad>>
Withdraw ==
  /\ approved /\ pinned /\ stage = "Returned" /\ stage' = "WithdrawalPending"
  /\ approved' = FALSE /\ UNCHANGED <<price, ready, pinned, paid, returned, consumed, bad>>
Reconcile ==
  /\ approved /\ pinned /\ stage \in {"FundingPending", "WithdrawalPending"}
  /\ stage' = IF stage = "FundingPending" THEN "Funded" ELSE "PaidOut"
  /\ approved' = FALSE /\ UNCHANGED <<price, ready, pinned, paid, returned, consumed, bad>>
Next == Review \/ Change \/ Disable \/ Send("New","FundingPending") \/ Reconcile
        \/ Send("Funded","Issued") \/ Send("Issued","Active") \/ Return \/ Withdraw \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeCreator == /\ ~bad /\ returned \in {0,paid} /\ (consumed => returned = 0)
               /\ (stage = "FundingPending" => paid = 0)
               /\ (stage = "PaidOut" => returned = 3 /\ ~consumed)
NeverActivated == ~consumed
NeverRepriced == ~(price = 5 /\ stage = "PaidOut")
NeverStale == ~(approved /\ ~pinned)
NeverPending == stage # "FundingPending"
=============================================================================
