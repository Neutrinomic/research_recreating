----------------------------- MODULE PinnedExit ------------------------------
EXTENDS Integers, ICRules
CONSTANTS Redirect, AcceptCollision, TrustHint, LateEntry
VARIABLE s
vars == <<s>>
Init ==
  /\ s \in {[phase |-> "Active", latest |-> 1, claim |-> "Free", action |-> a,
             target |-> 0, admission |-> "None", observed |-> FALSE,
             hint |-> "None", matched |-> FALSE, paid |-> FALSE]
              : a \in {"Exit","Increase"}}
Turn(next) == s' = Commit(s, next, TRUE, TRUE)
Retire ==
  /\ s.phase = "Active"
  /\ Turn([s EXCEPT !.phase = "Retiring"])
Fence ==
  /\ s.phase = "Retiring"
  /\ Turn([s EXCEPT !.phase = "Retired"])
Replace ==
  /\ s.phase = "Retired" /\ s.latest = 1
  /\ Turn([s EXCEPT !.latest = 2])
Worker ==
  /\ s.claim = "Free" /\ s.phase = "Active"
  /\ Turn([s EXCEPT !.claim = "Automatic"])
Owner ==
  /\ s.claim = "Free"
  /\ (s.action = "Exit" \/ s.phase = "Active" \/ LateEntry)
  /\ Turn([s EXCEPT !.claim = "Owner", !.admission = s.phase,
                    !.target = IF Redirect THEN s.latest ELSE 1])
Read ==
  /\ s.claim # "Free" /\ ~s.observed
  /\ (s.claim = "Owner" \/ AcceptCollision)
  /\ Turn([s EXCEPT !.observed = TRUE, !.target = IF Redirect THEN s.latest ELSE 1])
Reconcile ==
  /\ s.observed /\ ~s.paid
  /\ \E exact \in BOOLEAN :
        Turn([s EXCEPT !.hint = IF exact THEN "Correct" ELSE "Wrong",
                      !.matched = exact, !.paid = exact \/ TrustHint])
Next == Retire \/ Fence \/ Replace \/ Worker \/ Owner \/ Read \/ Reconcile \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Pinned ==
  /\ s.target \in 0..1
  /\ (s.observed => s.claim = "Owner")
  /\ (s.paid => s.matched)
  /\ (s.action = "Increase" => s.admission \in {"None","Active"})
NeverExited == ~(s.paid /\ s.latest = 2 /\ s.admission = "Retired")
NeverRetiring == ~(s.observed /\ s.admission = "Retiring")
NeverCollision == ~(s.claim = "Automatic" /\ s.latest = 2 /\ ~s.observed)
NeverRefusedHint == ~(s.hint = "Wrong" /\ ~s.paid)
==============================================================================
