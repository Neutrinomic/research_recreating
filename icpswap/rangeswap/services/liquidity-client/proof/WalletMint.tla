----------------------------- MODULE WalletMint ------------------------------
EXTENDS Integers, ICRules
CONSTANTS RepeatUnknown, StaleApproval
VARIABLE s
vars == <<s>>
Init ==
  s = [phase |-> "Start", leg |-> 1, signed |-> <<0,0>>, denied |-> <<0,0>>, paid |-> <<0,0>>, credit |-> <<0,1>>,
       positions |-> 0, changed |-> FALSE, unauthorized |-> FALSE,
       recovered |-> FALSE, replayed |-> FALSE]
Fresh == ~s.changed \/ StaleApproval
Turn(image) == s' = Commit(s, image, TRUE, TRUE)
Change == /\ ~s.changed /\ Turn([s EXCEPT !.changed = TRUE])
Send ==
  /\ (s.phase = "Start" \/ (s.phase = "Unknown" /\ RepeatUnknown)
         \/ (s.phase = "Refused" /\ s.denied[s.leg] = 1))
  /\ Fresh
  /\ Turn([s EXCEPT !.phase = "Sent", !.signed[s.leg] = @ + 1, !.unauthorized = s.changed])
Ledger ==
  /\ s.phase = "Sent"
  /\ \/ Turn([s EXCEPT !.phase = "Refused", !.denied[s.leg] = @ + 1])
     \/ Turn([s EXCEPT !.phase = "Unknown"])
     \/ \E lost \in BOOLEAN :
          Turn([s EXCEPT !.phase = IF lost THEN "Unknown" ELSE "Paid",
                         !.paid[s.leg] = @ + 1])
Late ==
  /\ s.phase = "Unknown" /\ s.paid[s.leg] = 0
  /\ Turn([s EXCEPT !.paid[s.leg] = 1])
Reconcile ==
  /\ s.phase = "Unknown" /\ s.paid[s.leg] = 1
  /\ Turn([s EXCEPT !.phase = "Paid", !.recovered = TRUE])
Credit ==
  /\ s.phase = "Paid"
  /\ Turn([s EXCEPT !.credit[s.leg] = 2,
                   !.leg = 2, !.phase = IF s.leg = 1 THEN "Start" ELSE "Ready"])
Mint ==
  /\ s.phase = "Ready" /\ Fresh
  /\ Turn([s EXCEPT !.credit = <<0,0>>, !.positions = @ + 1,
                   !.phase = "Minted", !.unauthorized = s.changed])
Replay ==
  /\ s.phase = "Minted" /\ ~s.replayed
  /\ Turn([s EXCEPT !.replayed = TRUE])
Next == Change \/ Send \/ Ledger \/ Late \/ Reconcile \/ Credit \/ Mint \/ Replay \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeMint ==
  /\ ~s.unauthorized /\ s.positions \in 0..1
  /\ \A i \in 1..2 :
       /\ s.signed[i] \in 0..2 /\ s.paid[i] \in 0..1
       /\ s.signed[i] - s.denied[i] \in s.paid[i]..1
       /\ s.credit[i] + 2 * s.positions +
            (IF i = s.leg /\ s.paid[i] = 1 /\ s.phase \in {"Unknown","Paid"} THEN 3 - i ELSE 0)
          = i - 1 + (3 - i) * s.paid[i]
NeverMissingEvidence == ~(s.phase = "Unknown" /\ s.paid[s.leg] = 0)
NeverRetried == ~(s.phase = "Minted" /\ s.denied = <<1,1>>)
NeverExhausted == ~(s.phase = "Refused" /\ s.denied[s.leg] = 2)
NeverPaidOnce == ~(s.phase = "Minted" /\ s.recovered /\ s.replayed)
NeverRetained == ~(s.leg = 2 /\ s.phase = "Refused" /\ s.credit[1] = 2)
NeverHeld == ~(s.phase = "Ready" /\ s.changed)
==============================================================================
