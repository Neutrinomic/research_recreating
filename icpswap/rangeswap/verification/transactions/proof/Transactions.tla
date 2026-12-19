----------------------------- MODULE Transactions -----------------------------
EXTENDS Naturals, Sequences, FiniteSets
CONSTANT Fault
VARIABLE x
(* Slots 1 and 3 were settled on C12. Slot 2 was funded but unresolved
   across KEEP. Slot 4 is new. All four callers may reuse owner number 1.
   The deployment accepts only current authenticated controllers. *)
Old == {1,3}
Slots == 1..4
Ran(s) == {s[i] : i \in 1..Len(s)}
Expected == <<1,3>> \o x.actual
Ready == IF x.cursor = 3 THEN x.prefix \o x.tail ELSE x.prefix
Visible == Ran(Ready)
Init ==
  x = [cursor |-> 0, prefix |-> <<>>, tail |-> <<>>, actual |-> <<>>,
       late |-> {}, saved |-> {}, ack |-> {}, cut |-> FALSE, paused |-> FALSE,
       current |-> TRUE, paid |-> {}, oldReply |-> FALSE, wrong |-> FALSE,
       overwritten |-> FALSE, missing |-> FALSE, private |-> TRUE,
       freshFill |-> FALSE, firstPrice |-> 0, price |-> 1, applied |-> 0]
Scan ==
  LET i == x.cursor+1
      done == i \in Old \cup Ran(x.actual)
      copy == done /\ (i \notin x.late \/ Fault = "late")
  IN /\ i <= 3 /\ ~x.paused /\ x.current
     /\ x' = [x EXCEPT !.cursor = i, !.late = @ \ {i},
        !.prefix = IF copy THEN Append(@, i) ELSE @]
Fill ==
  /\ ~x.freshFill
  /\ x' = [x EXCEPT !.freshFill = TRUE, !.firstPrice = x.price]
Move ==
  /\ x.price = 1
  /\ x' = [x EXCEPT !.price = 2]
Complete(i) ==
  /\ i \notin Ran(x.actual) /\ (i = 2 \/ x.freshFill)
  /\ x' = [x EXCEPT
      !.late = IF i <= 3 /\ x.cursor < i THEN @ \cup {i} ELSE @,
      !.tail = Append(@, IF Fault = "ownerId" THEN 1 ELSE i),
      !.actual = Append(@, i), !.paid = @ \cup {i},
      !.applied = IF i = 4 THEN IF Fault = "price" THEN x.price ELSE x.firstPrice ELSE @,
      !.missing = @ \/ (i = 2 /\ Fault = "invent")]
Persist(i) ==
  /\ i \in Visible /\ x.current
  /\ x' = [x EXCEPT !.saved = @ \cup {i}]
Ack(i) ==
  /\ i \in Visible /\ (i \in x.saved \/ Fault = "unsaved")
  /\ (x.current \/ Fault = "revoked") /\ (~x.paused \/ Fault = "paused")
  /\ x' = [x EXCEPT !.ack = @ \cup {i},
       !.wrong = @ \/ ~x.current \/ x.paused,
       !.oldReply = @ \/ (i \in x.ack),
       !.overwritten = @ \/ (i \in x.ack /\ Fault = "repeated")]
InvalidBatch ==
  /\ x.current /\ ~x.paused /\ Visible # {}
  /\ Fault \in {"mutated","wrongPool","partial"}
  /\ x' = [x EXCEPT !.wrong = TRUE]
Read ==
  /\ ~x.current /\ Visible # {}
  /\ x' = [x EXCEPT !.private = Fault # "disclose"]
Keep ==
  /\ x.paused /\ ~x.cut
  /\ x' = [x EXCEPT !.cut = TRUE, !.ack = IF Fault = "rollback" THEN {} ELSE @,
     !.wrong = @ \/ (Fault = "rollback" /\ x.ack # {})]
Next ==
  \/ Scan \/ Fill \/ Move \/ Complete(2) \/ Complete(4) \/ InvalidBatch \/ Read \/ Keep
  \/ \E i \in Slots: Persist(i) \/ Ack(i)
  \/ x' = [x EXCEPT !.paused = ~@]
  \/ x' = [x EXCEPT !.current = ~@]
Spec == Init /\ [][Next]_<<x>>
Sound ==
  /\ x.private /\ ~x.wrong /\ ~x.overwritten /\ ~x.missing
  /\ x.paid = Ran(x.actual)
  /\ x.ack \subseteq x.saved /\ x.saved \subseteq Visible
  /\ x.tail = x.actual
  /\ x.late = (x.paid \cap {2}) \ (1..x.cursor)
  /\ x.prefix = SelectSeq(<<1,3>>, LAMBDA i : i <= x.cursor)
  /\ Ready = SubSeq(Expected, 1, Len(Ready))
  /\ (4 \in x.paid => x.applied = x.firstPrice)
  /\ (x.cursor = 3 => Visible = Old \cup x.paid)
NeverLate == x.late = {}
NeverPending == ~(x.cursor = 3 /\ x.ack = {1,3,4} /\ 2 \notin x.paid)
NeverGap == ~(3 \in x.ack /\ 1 \notin x.ack)
NeverReplay == ~x.oldReply
NeverReordered == x.actual # <<4,2>>
NeverKept == ~(x.cut /\ x.ack = Slots /\ ~x.current)
NeverPrice == ~(4 \in x.paid /\ x.applied = 1 /\ x.price = 2)
=============================================================================
