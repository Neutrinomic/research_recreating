----------------------------- MODULE Window -----------------------------
EXTENDS Naturals, FiniteSets, ICRules
CONSTANT Bug
VARIABLE s
Expected == {1,2}
Defects == {"paused","stale","unknown","allocated","approval","identity","version","authority"}
Init ==
   s = [at |-> "inspect", parts |-> Expected, defect |-> "none", sends |-> 0,
        blocked |-> FALSE, committed |-> FALSE, lost |-> FALSE, erased |-> {},
        lock |-> TRUE, paid |-> 0]
Read ==
   /\ s.at = "inspect"
   /\ s' = [s EXCEPT !.at = "pending"]
\* The approved review can be overtaken by a single change before dispatch.
Drift ==
   /\ s.at = "pending" /\ s.defect = "none" /\ s.parts = Expected
   /\ \/ \E d \in Defects: s' = [s EXCEPT !.defect = d]
      \/ s' = [s EXCEPT !.parts = {1,2,3}]
      \/ s' = [s EXCEPT !.parts = {1,3}]
      \/ s' = [s EXCEPT !.lock = FALSE]
Send ==
   LET ok == /\ s.defect \in {"none", Bug}
             /\ (s.lock \/ Bug = "unguarded")
             /\ CASE Bug = "count" -> Cardinality(s.parts) = 2
                   [] Bug = "subset" -> Expected \subseteq s.parts
                   [] OTHER -> s.parts = Expected
   IN /\ s.at = "pending"
      /\ s' = [s EXCEPT !.at = IF ok THEN "sent" ELSE "declined",
                !.sends = IF ok THEN 1 ELSE 0]
Compete ==
   /\ s.at \in {"sent","await"} /\ ~s.blocked
   /\ s' = IF s.lock /\ Bug # "concurrent"
      THEN [s EXCEPT !.blocked = TRUE]
      ELSE [s EXCEPT !.parts = @ \cup {3}, !.blocked = TRUE]
Effect ==
   /\ s.at = "sent"
   /\ \/ s' = [s EXCEPT !.at = "await", !.erased = s.parts, !.committed = TRUE, !.parts = {}]
      \/ s' = [s EXCEPT !.at = "uncertain", !.lost = TRUE]
Reply ==
   /\ s.at = "await"
   /\ \/ s' = [s EXCEPT !.at = "confirmed"]
      \/ s' = [s EXCEPT !.at = "uncertain", !.lost = TRUE]
Retry ==
   /\ s.at = "uncertain" /\ s.sends = 1 /\ Bug = "retry"
   /\ s' = [s EXCEPT !.sends = 2]
Activate ==
   /\ (s.at = "confirmed" \/ (s.at = "uncertain" /\ Bug = "optimistic"))
   /\ s' = [s EXCEPT !.at = "active", !.paid = 1]
Next == Read \/ Drift \/ Send \/ Compete \/ Effect \/ Reply \/ Retry \/ Activate \/ UNCHANGED s
Spec == Init /\ [][Next]_s
Guarded ==
   /\ s.sends <= 1
   /\ (s.sends > 0 => s.lock /\ s.defect = "none")
   /\ (s.at = "sent" => s.parts = Expected)
   /\ (s.committed => s.erased = Expected /\ s.parts = {})
   /\ (~s.committed => s.erased = {})
   /\ (s.at = "active" => s.committed /\ ~s.lost /\ s.paid = 1)
   /\ (s.at # "active" => s.paid = 0)
NeverActive == s.at # "active"
NeverBlocked == ~(s.blocked /\ s.at = "active")
NeverDisputed == ~(s.lost /\ s.committed)
NeverNotSent == ~(s.lost /\ ~s.committed)
NeverModified == ~(s.at = "declined" /\ s.parts = {1,3})
NeverExtra == ~(s.at = "declined" /\ s.parts = {1,2,3})
NeverNoLock == ~(s.at = "declined" /\ ~s.lock)
NeverPaused == ~(s.at = "declined" /\ s.defect = "paused")
NeverAllocated == ~(s.at = "declined" /\ s.defect = "allocated")
NeverStale == ~(s.at = "declined" /\ s.defect = "stale")
NeverUnknown == ~(s.at = "declined" /\ s.defect = "unknown")
=========================================================================
