----------------------------- MODULE HistoryView -------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLE x
vars == <<x>>
(* One retained record. Pending can be empty because a different private
   consumer saved it. Saved but unconfirmed remains a local recovery job. *)
Phases == {"Other","Paused","Index","Stale","Saved","Fresh","BeforeAck"}
Legs == {"Absent","Denied","Dust","Returned","Paid0","Paid1","Held"}
Init == x = [phase |-> "Paused", leg |-> "Absent", legacy |-> FALSE,
             delegated |-> FALSE, writes |-> 0]
Next ==
  \/ \E p \in Phases : x' = [x EXCEPT !.phase = p]
  \/ \E l \in Legs : x' = [x EXCEPT !.leg = l]
  \/ x' = [x EXCEPT !.legacy = ~@]
  \/ x' = [x EXCEPT !.delegated = ~@]
  \/ x' = [x EXCEPT !.writes = Commit(@, 1, Fault = "write", TRUE)]
Spec == Init /\ [][Next]_vars

Caught == x.phase = "Fresh" \/ (x.phase = "Other" /\ Fault = "pending")
          \/ (x.phase = "BeforeAck" /\ Fault = "stale")
Reconcile == x.phase = "Saved" /\ Fault # "skip"
Publish == Fault = "publish" /\ x.delegated
Paid == x.leg \in {"Paid0","Paid1"} \/ (Fault = "release" /\ x.leg = "Returned")
Kept == x.leg \in {"Dust","Returned"}
Show == x.leg # "Held" \/ Fault = "held"
Block == CASE x.leg = "Paid1" -> 1
              [] x.leg = "Paid0" /\ Fault # "zero" -> 0
              [] OTHER -> 2
Prior == IF x.legacy THEN "Unknown"
         ELSE IF x.delegated /\ Fault # "owner" THEN "Prior" ELSE "Actor"
ShowBreakdown == ~x.legacy \/ Fault = "invent"
Honest ==
  /\ Caught = (x.phase = "Fresh")
  /\ Reconcile = (x.phase = "Saved")
  /\ ~Publish /\ x.writes = 0
  /\ (Show => x.leg # "Held")
  /\ (Paid => ~Kept)
  /\ (Paid = (Block \in 0..1))
  /\ (x.leg = "Paid0" => Block = 0)
  /\ (x.legacy => (~ShowBreakdown /\ Prior = "Unknown"))
  /\ (x.delegated => Prior # "Actor")
NeverFresh == ~Caught
NeverRecovered == ~(Reconcile /\ Block = 0)
NeverUnknown == ~(x.delegated /\ Prior = "Unknown" /\ Kept)
NeverOther == ~(x.phase = "Other" /\ ~Caught /\ x.leg = "Paid1")
NeverHidden == Show
============================================================================
