------------------------ MODULE SameNumber ------------------------
EXTENDS Integers, ICRules
CONSTANTS Early, Blind, Renumber, Forget, DropOld, WrongOwner, FalseEvidence
VARIABLE s
vars == <<s>>
Init ==
  s = [phase |-> "Lost", elapsed |-> FALSE, signed |-> FALSE,
       current |-> 1, same |-> TRUE, saved |-> {1}, accepted |-> {},
       seen |-> 0, oldPossible |-> TRUE, status |-> "Missing"]
Turn(v) == s' = Commit(s, v, TRUE, TRUE)
Wait == /\ s.phase = "Lost" /\ Turn([s EXCEPT !.elapsed = TRUE])
Review ==
  /\ s.phase = "Lost" /\ (s.elapsed \/ Early)
  /\ Turn([s EXCEPT !.phase = "Reviewed", !.same = ~WrongOwner])
Owner ==
  /\ s.phase = "Reviewed"
  /\ \/ Turn([s EXCEPT !.phase = "Ready", !.signed = TRUE])
     \/ Turn([s EXCEPT !.phase = IF Blind THEN "Ready" ELSE "Cancelled"])
Record ==
  /\ s.phase = "Ready"
  /\ Turn([s EXCEPT !.phase = "Recorded", !.current = IF Renumber THEN 2 ELSE 1,
                    !.saved = IF DropOld THEN {2} ELSE {1,2}])
(* Observation of expiry can race with the first update or a delayed response. *)
First ==
  /\ s.phase = "Recorded" /\ s.accepted = {}
  /\ Turn([s EXCEPT !.accepted = {1}])
Second ==
  /\ s.phase = "Recorded"
  /\ \/ Turn([s EXCEPT !.phase = "Inspect", !.status = "Declined", !.oldPossible = ~Forget])
     \/ Turn([s EXCEPT !.phase = "Inspect", !.status = "Lost"])
     \/ Turn([s EXCEPT !.phase = "Inspect",
         !.status = IF 1 \in s.accepted THEN "Conflict" ELSE "Admitted",
         !.accepted = IF @ = {} \/ s.current # 1 THEN @ \cup {2} ELSE @])
Inspect ==
  /\ s.phase = "Inspect"
  /\ \/ Turn([s EXCEPT !.phase = "Held"])
     \/ (\E x \in s.accepted : Turn([s EXCEPT !.phase = "Final", !.seen = x]))
     \/ (FalseEvidence /\ Turn([s EXCEPT !.phase = "Final", !.seen = 3]))
Next == Wait \/ Review \/ Owner \/ Record \/ First \/ Second \/ Inspect \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Guarded ==
 /\ s.oldPossible /\ 1 \in s.saved /\ s.current = 1 /\ s.accepted # {1,2}
 /\ (s.phase \in {"Recorded","Inspect","Held","Final"} =>
      s.elapsed /\ s.signed /\ s.same /\ 2 \in s.saved)
 /\ (s.phase = "Final" => s.seen \in s.saved /\ s.seen \in s.accepted)
NeverOriginal == ~(s.phase = "Final" /\ s.seen = 1 /\ s.status = "Conflict")
NeverReplacement == ~(s.phase = "Final" /\ s.seen = 2)
NeverRefusal == ~(s.phase = "Held" /\ s.status = "Declined")
NeverTimeout == ~(s.phase = "Held" /\ s.status = "Lost")
NeverCancel == ~(s.phase = "Cancelled")
==================================================================
