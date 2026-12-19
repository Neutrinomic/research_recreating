-------------------------- MODULE IndexedRefund ---------------------------
EXTENDS Integers, ICRules
CONSTANTS TailFault, IdentityFault, DustFault, HoldFault, ConsentFault, StaleFault, RetryFault
VARIABLE s
vars == <<s>>
Init ==
  s \in {[phase |-> "Prefix", reason |-> r, complete |-> FALSE, consent |-> FALSE,
         changed |-> FALSE, sends |-> 0, received |-> 0] :
         r \in {"Clear","OtherPool","Dust","Position","Reserved","Funding"}}
Turn(next) == s' = Commit(s, next, TRUE, TRUE)
Eligible == s.complete /\ s.reason = "Clear"
CanReview == (s.complete \/ TailFault)
    /\ (s.reason # "OtherPool" \/ IdentityFault)
    /\ (s.reason # "Dust" \/ DustFault)
    /\ (s.reason \notin {"Position","Reserved","Funding"} \/ HoldFault)
Scan ==
  /\ s.phase = "Prefix"
  /\ \/ Turn([s EXCEPT !.phase = "Review", !.complete = TRUE])
     \/ Turn([s EXCEPT !.phase = "Review"])
Review ==
  /\ s.phase = "Review"
  /\ IF CanReview THEN
        \/ Turn([s EXCEPT !.phase = "Journal", !.consent = TRUE])
        \/ Turn([s EXCEPT !.phase = IF ConsentFault THEN "Journal" ELSE "Stop"])
     ELSE Turn([s EXCEPT !.phase = "Stop"])
CommitGuard ==
  /\ s.phase = "Journal"
  /\ \/ Turn([s EXCEPT !.phase = "Unknown", !.sends = 1])
     \/ Turn([s EXCEPT !.phase = IF StaleFault THEN "Unknown" ELSE "Stale",
                       !.changed = TRUE, !.sends = IF StaleFault THEN 1 ELSE 0])
     \/ Turn([s EXCEPT !.phase = "NoEvidence"])
Recover ==
  /\ s.phase = "Unknown"
  /\ \/ Turn([s EXCEPT !.phase = "Paid", !.received = 1])
     \/ Turn([s EXCEPT !.phase = "Inspect"])
     \/ (RetryFault /\ Turn([s EXCEPT !.phase = "Repeat", !.sends = 2]))
Next == Scan \/ Review \/ CommitGuard \/ Recover \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Guarded ==
  /\ s.sends <= 1 /\ s.received <= s.sends
  /\ (s.sends > 0 => Eligible /\ s.consent /\ ~s.changed)
  /\ (s.phase = "Paid" => s.received = 1)
NeverPaid == ~(s.phase = "Paid")
NeverHeld == ~(s.phase = "Stop" /\ s.complete /\ s.reason = "Reserved")
NeverPosition == ~(s.phase = "Stop" /\ s.complete /\ s.reason = "Position")
NeverDust == ~(s.phase = "Stop" /\ s.complete /\ s.reason = "Dust")
NeverTail == ~(s.phase = "Stop" /\ ~s.complete /\ s.reason = "Clear")
NeverStale == ~(s.phase = "Stale")
NeverPending == ~(s.phase = "Inspect")
NeverLost == ~(s.phase = "NoEvidence")
=============================================================================
