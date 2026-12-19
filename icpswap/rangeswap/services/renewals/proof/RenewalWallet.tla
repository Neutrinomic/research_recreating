-------------------------- MODULE RenewalWallet --------------------------
EXTENDS Integers, ICRules
CONSTANTS WrongPool, SkipConsent, StaleTerms, SpendDust, SkipCooldown, RetryLost, FalseReceipt
VARIABLE s
vars == <<s>>
Init ==
  s \in {[phase |-> "Review", ready |-> kind, id |-> 1, high |-> 9,
         changed |-> FALSE, ownerSigned |-> FALSE, waited |-> TRUE, match |-> TRUE,
         sends |-> 0, journal |-> 0, paid |-> 0] :
         kind \in {"Eligible","Dust","Replacement","Pending"}}
Turn(next) == s' = Commit(s, next, TRUE, TRUE)
Eligible == s.ready = "Eligible"
Review ==
  /\ s.phase = "Review"
  /\ IF Eligible \/ (s.ready = "Dust" /\ SpendDust) \/ (s.ready = "Replacement" /\ WrongPool)
     THEN Turn([s EXCEPT !.phase = "Consent"])
     ELSE Turn([s EXCEPT !.phase = "Stopped"])
Allow ==
  /\ s.phase = "Consent"
  /\ \/ Turn([s EXCEPT !.phase = "Prepared", !.ownerSigned = TRUE])
     \/ Turn([s EXCEPT !.phase = "Prepared", !.ownerSigned = TRUE, !.changed = TRUE])
     \/ Turn([s EXCEPT !.phase = IF SkipConsent THEN "Prepared" ELSE "Stopped"])
Journal ==
  /\ s.phase = "Prepared" /\ (~s.changed \/ StaleTerms)
  /\ Turn([s EXCEPT !.phase = "Recorded", !.journal = s.id])
Send ==
  /\ s.phase = "Recorded"
  /\ Turn([s EXCEPT !.phase = "Unknown", !.sends = @ + 1])
Resolve ==
  /\ s.phase = "Unknown"
  /\ \/ Turn([s EXCEPT !.phase = "Paid", !.paid = 1])
     \/ Turn([s EXCEPT !.phase = IF FalseReceipt THEN "Paid" ELSE "Blocked",
                      !.match = FALSE, !.paid = IF FalseReceipt THEN 1 ELSE 0])
     \/ Turn([s EXCEPT !.phase = "Timeout"])
     \/ (s.id = 1 /\ Turn([s EXCEPT !.phase = "Released", !.ownerSigned = FALSE,
                                    !.waited = FALSE, !.id = 2]))
Retry ==
  /\ s.phase = "Released"
  /\ \/ Turn([s EXCEPT !.waited = TRUE])
     \/ ((s.waited \/ SkipCooldown) /\ Turn([s EXCEPT !.phase = "Review"]))
Lost ==
  /\ s.phase = "Timeout" /\ RetryLost
  /\ Turn([s EXCEPT !.phase = "Recorded"])
Next == Review \/ Allow \/ Journal \/ Send \/ Resolve \/ Retry \/ Lost \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Guarded ==
  /\ s.high = 9 /\ s.sends <= s.journal /\ s.paid <= 1
  /\ (s.phase \in {"Recorded","Unknown","Timeout","Paid"} =>
       Eligible /\ s.ownerSigned /\ ~s.changed /\ s.waited /\ s.journal = s.id)
  /\ (s.paid > 0 => s.match)
NeverRestart == ~(s.phase = "Timeout" /\ s.journal = 1)
NeverRetry == ~(s.phase = "Paid" /\ s.id = 2)
NeverFirst == ~(s.phase = "Paid" /\ s.id = 1)
NeverCooldown == ~(s.phase = "Released" /\ ~s.waited)
NeverStale == ~(s.phase = "Prepared" /\ s.changed)
NeverForeign == ~(s.phase = "Stopped" /\ s.ready = "Replacement")
NeverDust == ~(s.phase = "Stopped" /\ s.ready = "Dust")
NeverBadReceipt == ~(s.phase = "Blocked")
=============================================================================
