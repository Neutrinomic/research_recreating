----------------------------- MODULE PrivateExport -------------------------
EXTENDS Integers, Sequences, ICRules
CONSTANT Fault
VARIABLE x
vars == <<x>>
(* The two physical transactions can share an owner-facing ID. They
   finished in reverse admission order. Each number stands for a complete,
   authenticated, settled record, including its pool and creation. *)
Expected == <<2,1>>
Prefix(n) == SubSeq(Expected,1,n)
Init ==
  x = [phase |-> "Poll", journal |-> <<>>, ack |-> 0, known |-> 0,
       upto |-> 0, changed |-> FALSE, foreign |-> FALSE, invalid |-> FALSE,
       lost |-> FALSE, duplicate |-> FALSE, refused |-> FALSE, crash |-> FALSE]
Move(next) == x' = next
(* A different controller can have saved and acknowledged both records.
   Only read the immutable, replicated archive relative to our own cursor. *)
Other ==
  /\ ~x.foreign
  /\ Move([x EXCEPT !.foreign = TRUE, !.known = IF Fault = "pending" THEN 2 ELSE @])
Poll ==
  /\ x.phase = "Poll" /\ x.known < 2
  /\ \E next \in (x.known + 1)..2 :
      /\ (Len(x.journal) = x.known \/ next = Len(x.journal))
      /\ Move([x EXCEPT !.phase = "Page", !.upto = next])
BadPage ==
  /\ x.phase = "Page"
  /\ Move([x EXCEPT !.phase = "Poll", !.refused = TRUE,
                    !.journal = CASE Fault = "conflict" -> <<2,2>>
                                  [] Fault = "skip" -> <<1>>
                                  [] OTHER -> @])
Durable ==
  /\ x.phase = "Page"
  /\ LET prev == Len(x.journal)
         fresh == IF prev = x.upto THEN x.journal ELSE Prefix(x.upto)
     IN Move([x EXCEPT !.phase = "Saved",
                !.journal = CASE Fault = "blind" -> @
                              [] Fault = "partial" /\ x.upto = 2 -> Prefix(1)
                              [] Fault = "repeat" /\ x.upto = prev -> Append(@, Expected[x.upto])
                              [] OTHER -> fresh,
                !.duplicate = @ \/ (x.upto = prev)])
Restart ==
  /\ x.phase = "Saved" /\ x.crash = FALSE
  /\ Move([x EXCEPT !.phase = "Poll", !.crash = TRUE,
                    !.journal = IF Fault = "erase" THEN <<>> ELSE @,
                    !.invalid = Fault = "erase" /\ Len(x.journal) > 0])
(* A change to the client's actor or image before sending cannot expose
   a private receipt to another service or acknowledge as the wrong actor. *)
Switch ==
  /\ x.phase = "Saved"
  /\ Move([x EXCEPT !.phase = "Poll", !.changed = TRUE,
                    !.invalid = (Fault = "stale")])
Submit ==
  /\ x.phase = "Saved"
  /\ Move([x EXCEPT !.phase = "Sent"])
Reject ==
  /\ x.phase = "Sent"
  /\ Move([x EXCEPT !.phase = "Poll", !.refused = TRUE,
                    !.known = IF Fault = "confirm" THEN x.upto ELSE @])
(* Acknowledgment accepted in an IC turn. A lost reply leaves the
   receiver's cursor unchanged. An exact repeated acknowledgment succeeds. *)
Reply(ok) ==
  /\ x.phase = "Sent"
  /\ Move([x EXCEPT !.phase = "Poll",
                    !.ack = Commit(@, x.upto, TRUE, TRUE),
                    !.known = IF ok THEN x.upto ELSE @,
                    !.lost = @ \/ ~ok])
Next == Poll \/ Other \/ BadPage \/ Durable \/ Restart \/ Switch
        \/ Submit \/ Reject \/ Reply(TRUE) \/ Reply(FALSE) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
StoredFirst ==
  /\ x.journal \in {<<>>, <<2>>, Expected}
  /\ x.known <= x.ack /\ x.ack <= Len(x.journal)
  /\ (x.phase = "Sent" => x.upto <= Len(x.journal))
  /\ ~x.invalid
NeverRetried == ~(x.crash /\ x.duplicate /\ x.known = 2)
NeverWhole == ~(x.ack = 2 /\ x.known = 0)
NeverPartial == ~(x.ack = 1 /\ x.known = 1)
NeverObserved == ~(x.known = 2 /\ x.duplicate /\ x.lost)
NeverRejected == ~(x.refused /\ x.ack = 0)
NeverSwitch == ~(x.changed /\ x.known = 2)
NeverRebuilt == ~(x.foreign /\ x.known = 2)
============================================================================
