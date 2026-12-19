--------------------------- MODULE ExitConsent ----------------------------
EXTENDS Integers, ICRules
CONSTANTS ModeFault, AttemptsFault, TermsFault, ReplayFault, ConflictFault, ReceiverFault
VARIABLE s
vars == <<s>>
Init ==
  s \in {[phase |-> "Preview", mode |-> m, left |-> n, held |-> h, gross |-> g,
         seenMode |-> m, seenLeft |-> n, termsChanged |-> FALSE, free |-> 2,
         spent |-> 0, accepted |-> 0, wrongRecipient |-> FALSE] :
         m \in 0..2, n \in 1..2, h \in 0..1, g \in 1..2}
Turn(next) == s' = Commit(s, next, TRUE, TRUE)
Review ==
  /\ s.phase = "Preview"
  /\ \/ Turn([s EXCEPT !.phase = "Admit"])
     \/ Turn([s EXCEPT !.phase = "Admit", !.mode = IF @ = 2 THEN 1 ELSE @ + 1])
     \/ Turn([s EXCEPT !.phase = "Admit", !.left = @ - 1])
     \/ Turn([s EXCEPT !.phase = "Admit", !.termsChanged = TRUE])
Eligible == s.mode # 2 \/ (s.gross = 2 /\ s.left > 0 /\ (s.left > 1 \/ s.held = 0))
Current == s.mode = s.seenMode /\ s.left = s.seenLeft /\ ~s.termsChanged
Allow == Eligible /\ (ModeFault \/ s.mode = s.seenMode)
         /\ (AttemptsFault \/ s.left = s.seenLeft) /\ (TermsFault \/ ~s.termsChanged)
Admit ==
  /\ s.phase = "Admit"
  /\ IF Allow THEN
       Turn([s EXCEPT !.phase = "Recorded", !.accepted = 1, !.wrongRecipient = ReceiverFault,
                      !.free = @ - s.gross, !.spent = IF s.mode = 2 THEN 1 ELSE 0])
     ELSE Turn([s EXCEPT !.phase = "Refused"])
Retry ==
  /\ s.phase = "Recorded"
  /\ \/ Turn([s EXCEPT !.phase = "Replayed", !.accepted = IF ReplayFault THEN @ + 1 ELSE @])
     \/ Turn([s EXCEPT !.phase = IF ConflictFault THEN "Alias" ELSE "Conflict"])
Next == Review \/ Admit \/ Retry \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Guarded ==
  /\ s.free + s.accepted * s.gross = 2 /\ ~s.wrongRecipient
  /\ s.phase # "Alias"
  /\ (s.accepted > 0 => Current /\ Eligible /\ s.spent = (IF s.seenMode = 2 THEN 1 ELSE 0))
  /\ (s.phase = "Refused" => s.spent = 0 /\ s.accepted = 0)
NeverBoundary == ~(s.phase = "Refused" /\ s.mode = 2 /\ s.seenMode = 1 /\ Eligible)
NeverAttempts == ~(s.phase = "Refused" /\ s.mode = 2 /\ s.left # s.seenLeft /\ Eligible)
NeverTerms == ~(s.phase = "Refused" /\ s.termsChanged /\ Eligible)
NeverFull == ~(s.phase = "Recorded" /\ s.mode = 2 /\ s.held = 1)
NeverPart == ~(s.phase = "Recorded" /\ s.mode = 1 /\ s.gross = 1)
NeverReplay == ~(s.phase = "Replayed" /\ s.spent = 1)
NeverConflict == ~(s.phase = "Conflict" /\ s.spent = 1)
=============================================================================
