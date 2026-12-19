--------------------------- MODULE ProtectedExit ----------------------------
EXTENDS Integers, ICRules
CONSTANTS SpendHold, Partial, IgnoreDebt, Peer, Stale
VARIABLE s
vars == <<s>>
Init ==
  s \in {[phase |-> "Review", held |-> h, pending |-> f, owned |-> o,
         terminal |-> t, left |-> n, free |-> 2, debit |-> 0,
         changed |-> FALSE, queriedPeer |-> FALSE, rejected |-> FALSE] :
         h \in 0..1, f \in BOOLEAN, o \in BOOLEAN, t \in BOOLEAN, n \in 0..2}
Turn(next) == s' = Commit(s, next, TRUE, TRUE)
Debt == s.held > 0 \/ s.pending \/ s.owned
Blocked == s.terminal /\ (s.left = 0 \/ (s.left = 1 /\ Debt /\ ~IgnoreDebt))
Review ==
  /\ s.phase = "Review"
  /\ Turn([s EXCEPT !.phase = IF Blocked THEN "Stop" ELSE "Ready",
                    !.queriedPeer = Peer])
Change == /\ s.phase = "Ready" /\ Turn([s EXCEPT !.changed = TRUE])
Sign ==
  /\ s.phase = "Ready" /\ (~s.changed \/ Stale)
  /\ \E amount \in 1..(s.free + IF SpendHold THEN s.held ELSE 0):
       /\ (~s.terminal \/ Partial \/ amount = s.free \/ SpendHold)
       /\ Turn([s EXCEPT !.phase = "Signed", !.debit = amount,
                         !.free = @ - amount, !.left = IF s.terminal THEN @ - 1 ELSE @])
Refuse ==
  /\ s.phase = "Signed" /\ s.terminal
  /\ Turn([s EXCEPT !.phase = "Review", !.rejected = TRUE,
                    !.free = @ + s.debit, !.debit = 0])
Next == Review \/ Change \/ Sign \/ Refuse \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Guarded ==
  /\ s.free + s.debit = 2 /\ s.free >= 0 /\ ~s.queriedPeer
  /\ (s.phase = "Signed" =>
       /\ ~s.changed
       /\ (s.terminal => s.free = 0 /\ s.left >= 0 /\ (s.left = 0 => ~Debt)))
NeverAlongside == ~(s.phase = "Signed" /\ s.terminal /\ s.held = 1 /\ s.left = 1)
NeverFinal == ~(s.phase = "Signed" /\ s.terminal /\ s.left = 0 /\ ~Debt)
NeverOrdinary == ~(s.phase = "Signed" /\ ~s.terminal /\ s.debit = 1)
NeverFunding == ~(s.phase = "Stop" /\ s.left = 1 /\ s.pending /\ ~s.owned /\ s.held = 0)
NeverPosition == ~(s.phase = "Stop" /\ s.left = 1 /\ s.owned /\ ~s.pending /\ s.held = 0)
NeverProtected == ~(s.phase = "Stop" /\ s.left = 1 /\ s.held = 1 /\ s.rejected)
NeverExhausted == ~(s.phase = "Stop" /\ s.left = 0 /\ s.rejected)
=============================================================================
