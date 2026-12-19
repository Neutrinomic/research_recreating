--------------------------- MODULE InstallerBatch -------------------------
EXTENDS Integers, ICRules
CONSTANT Fault
VARIABLE x
vars == <<x>>
Ids == {1,2}
(* 0 means the reviewed revision. 1 holds the approved receipt.
   2 is a conflicting signer. 3 supersedes a matching immutable receipt. *)
Matching(n) == n \in {1,3}
Init ==
  x = [phase |-> "review", at |-> 1, ledger |-> <<0,0>>,
       known |-> {}, writes |-> <<0,0>>, stale |-> 0,
       lost |-> FALSE, interrupted |-> FALSE, retry |-> FALSE,
       delayed |-> 0, overlap |-> FALSE,
       wrong |-> FALSE, reason |-> "none", approved |-> FALSE]
Move(y) == x' = y
Review ==
  /\ x.phase = "review"
  /\ Move([x EXCEPT !.phase = "preflight", !.approved = TRUE])
Tamper ==
  /\ x.phase = "review"
  /\ Move([x EXCEPT !.phase = IF Fault = "tamper" THEN "preflight" ELSE "stop",
                    !.reason = "tampered"])
(* One drift can precede validation, arrive between checks or race
   the service's atomic compare-and-set. *)
Drift ==
  /\ x.stale = 0 /\ x.phase \notin {"done","stop"}
  /\ \E i \in Ids, event \in {"foreign","access","expired","staging","actor"} :
       Move([x EXCEPT !.stale = i, !.reason = event,
              !.ledger[i] = IF event = "foreign" THEN IF @ = 1 THEN 3 ELSE 2 ELSE @])
CanRead == x.reason \notin {"access","actor"}
Allowed(i) == x.stale # i \/ x.reason = "expired" \/ Matching(x.ledger[i])
Preflight ==
  /\ x.phase = "preflight"
  /\ LET ok == CanRead /\ (\A i \in Ids : Allowed(i) /\ x.ledger[i] # 3)
         blind == Fault = "preflight" /\ ~ok
     IN Move([x EXCEPT !.at = 1, !.known = {},
                !.phase = IF ok \/ blind THEN "read" ELSE "stop",
                !.wrong = @ \/ blind])
Read ==
  /\ x.phase = "read"
  /\ LET i == x.at
         v == x.ledger[i]
         matched == Matching(v) \/ (v = 2 /\ Fault = "other")
                       \/ (Fault = "cross" /\ Matching(x.ledger[3-i]))
         ok == CanRead /\ ~ (x.stale = i /\ x.reason = "staging")
         ready == v = 0 /\ x.reason # "expired"
     IN Move([x EXCEPT !.phase =
              CASE ~ok -> "stop"
                [] matched -> "record"
                [] ready -> "send"
                [] OTHER -> "stop"])
Send ==
  /\ x.phase = "send"
  /\ LET expired == x.reason = "expired"
         allowed == (CanRead \/ Fault = "identity") /\ (~expired \/ Fault = "expiry")
     IN Move([x EXCEPT !.phase = IF allowed THEN "sent" ELSE "stop",
           !.wrong = @ \/ (allowed /\ (~CanRead \/ expired \/ ~x.approved))])
(* A delivery may do nothing, lose its reply, or successfully return
   a code. Only a separate read can confirm the result. *)
Deliver ==
  /\ x.phase = "sent"
  /\ \E result \in {"trap","unknown","ok"} :
    LET i == x.at
        ok == x.ledger[i] = 0 /\ ~(x.stale = i /\ x.reason \in {"access","staging"})
        apply == result # "trap" /\ (ok \/ Fault = "stale")
        again == result = "unknown" /\ Fault = "repeat"
    IN Move([x EXCEPT
             !.ledger[i] = Commit(@,1,apply,TRUE),
             !.writes[i] = IF apply THEN IF again THEN 2 ELSE 1 ELSE @,
             !.phase = CASE result = "trap" /\ Fault = "blind" -> "record"
                       [] result = "ok" /\ apply -> "read"
                       [] OTHER -> "halt",
             !.lost = @ \/ result = "unknown",
             !.wrong = @ \/ (apply /\ ~ok)])
(* The response timed out before delivery. The host can restart,
   authorize the same bytes and even finish before this update runs.
   Expiry gates dispatch, not delivery. The per-service revision gates
   each commit regardless of the order in which the sends arrive. *)
Defer ==
  /\ x.phase = "sent" /\ x.delayed = 0
  /\ Move([x EXCEPT !.phase = "halt", !.delayed = x.at, !.lost = TRUE])
Late ==
  /\ x.delayed # 0
  /\ LET i == x.delayed
         ok == x.ledger[i] = 0 /\ ~(x.stale = i /\ x.reason \in {"access","staging"})
         repeat == Fault = "late" /\ x.ledger[i] = 1
     IN Move([x EXCEPT !.delayed = 0, !.overlap = @ \/ x.ledger[i] = 1,
               !.ledger[i] = Commit(@,1,ok,TRUE),
               !.writes[i] = IF ok \/ repeat THEN @ + 1 ELSE @])
Record ==
  /\ x.phase = "record"
  /\ LET i == x.at
     IN Move([x EXCEPT !.known = @ \cup {i},
               !.at = IF i = 1 THEN 2 ELSE 1,
               !.phase = IF x.ledger[i] = 3 THEN "stop"
                         ELSE IF i = 2 THEN "done" ELSE "read"])
Interrupt ==
  /\ x.phase \in {"record","read","send"}
  /\ Move([x EXCEPT !.phase = "halt", !.interrupted = TRUE])
Retry ==
  /\ x.phase = "halt"
  /\ Move([x EXCEPT !.phase = IF Fault = "skip" THEN "done" ELSE "preflight", !.retry = TRUE])
Next == Review \/ Tamper \/ Drift \/ Preflight \/ Read \/ Send
        \/ Defer \/ Late \/ Deliver \/ Record \/ Interrupt \/ Retry \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
ApprovedOnly ==
  /\ ~x.wrong
  /\ (x.phase \in {"preflight","read","send","sent","record","done"} => x.approved)
  /\ (x.phase = "done" => x.known = Ids)
  /\ \A i \in Ids :
       /\ x.writes[i] <= 1
       /\ (i \in x.known => Matching(x.ledger[i]) /\ x.writes[i] = 1)
NeverDone == x.phase # "done"
NeverPartial == ~(x.phase = "halt" /\ x.ledger = <<1,0>>)
NeverRetried == ~(x.phase = "done" /\ x.retry /\ x.lost)
NeverRestarted == ~(x.phase = "done" /\ x.retry /\ x.interrupted)
NeverRevoked == ~(x.phase = "stop" /\ x.reason = "access" /\ x.ledger = <<1,0>>)
NeverConflict == ~(x.phase = "stop" /\ x.ledger = <<1,2>>)
NeverSuperseded == ~(x.phase = "stop" /\ x.ledger = <<3,0>>)
NeverStale == ~(x.phase = "halt" /\ x.reason = "staging" /\ x.ledger = <<0,0>>)
NeverExpired == ~(x.phase = "stop" /\ x.reason = "expired" /\ x.ledger = <<1,0>>)
NeverDelayed == ~(x.phase = "done" /\ x.overlap)
NeverTampered == x.reason # "tampered"
=============================================================================
