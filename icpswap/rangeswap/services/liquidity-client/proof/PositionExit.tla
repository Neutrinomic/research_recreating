---------------------------- MODULE PositionExit ----------------------------
EXTENDS Integers, ICRules
CONSTANTS BreakBound, ReleaseUnknown, RepeatCommit
VARIABLE s
vars == <<s>>
Init ==
  /\ s \in {[phase |-> "Review", quote |-> 100, current |-> 100, floor |-> n,
             owner |-> TRUE, burned |-> 0, gross |-> 0, reserved |-> 0,
             sent |-> 0, available |-> 0, refusal |-> FALSE, replayed |-> FALSE]
             : n \in {99,100}}
Turn(next) == s' = Commit(s, next, TRUE, TRUE)
Change ==
  /\ s.phase = "Review"
  /\ \/ Turn([s EXCEPT !.owner = FALSE])
     \/ \E m \in {98,99,100} : Turn([s EXCEPT !.current = m])
CommitExit ==
  /\ s.phase = "Review" /\ s.owner
  /\ (s.current >= s.floor \/ BreakBound)
  /\ Turn([s EXCEPT !.phase = "Reserved", !.burned = 1,
                    !.gross = s.current, !.reserved = s.current])
Replay ==
  /\ s.burned = 1 /\ ~s.replayed
  /\ Turn([s EXCEPT !.replayed = TRUE, !.burned = IF RepeatCommit THEN 2 ELSE 1])
Attempt ==
  /\ s.phase = "Reserved"
  /\ \/ Turn([s EXCEPT !.phase = "FeeHold", !.refusal = TRUE])
     \/ Turn([s EXCEPT !.phase = "Unknown"])
Receipt ==
  /\ s.phase \in {"Reserved","Unknown"}
  /\ Turn([s EXCEPT !.phase = "Paid", !.reserved = 0, !.sent = s.gross])
OwnerReturn ==
  /\ (s.phase = "FeeHold" \/ (s.phase = "Unknown" /\ ReleaseUnknown))
  /\ Turn([s EXCEPT !.phase = "Returned", !.reserved = 0, !.available = s.gross])
Next == Change \/ CommitExit \/ Replay \/ Attempt \/ Receipt \/ OwnerReturn \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeExit ==
  /\ s.burned \in 0..1 /\ s.reserved + s.sent + s.available = s.gross
  /\ (s.burned > 0 => s.owner /\ s.gross >= s.floor)
  /\ (s.available > 0 => s.refusal)
NeverTolerated == ~(s.phase = "Paid" /\ s.floor = 99 /\ s.gross = 99 /\ s.replayed)
NeverReturned == ~(s.phase = "Returned" /\ s.available = s.gross /\ s.replayed)
NeverBlocked == ~(s.phase = "Unknown" /\ s.reserved > 0 /\ ~s.refusal)
==============================================================================
