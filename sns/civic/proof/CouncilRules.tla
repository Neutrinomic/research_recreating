------------------------------ MODULE CouncilRules ----------------------------
EXTENDS Naturals
\* Fixed ID 1, two equally funded owners. Weight unit = 1.25 CIV. Extending
\* the second lock from one to two years changes 9 to 10 only before filing.
\* Phase 0 absent, 1 building, 2 open, 3 adopted, 4 rejected, 5 executed.
\* The first record for applying the fee revision is reserved at filing.
\* This path samples the execution window. Expiry is modeled separately.
GraphActions == 1..12
GraphInitial == [members |-> 0, live |-> 0, longer |-> 0, stage |-> 0,
    basis |-> 0, vote |-> 0, total |-> 0, yes |-> 0, no |-> 0, fans |-> 0,
    fee |-> 1, rev |-> 0, held |-> 0, lost |-> 0, written |-> 0, due |-> 0]
Record(s) == [kind |-> "commit", state |-> [s EXCEPT !.written = @+1], reply |-> 1]
Reject(s) == [kind |-> "refusal", state |-> s, reply |-> 0]
Pass(s) == /\ 100*s.yes >= 20*s.total /\ 100*s.yes > 67*(s.yes+s.no)
           /\ s.fans >= 2
GraphStep(s,a) ==
    CASE a = 1 /\ s.members < 2 -> Record([s EXCEPT !.members = @+1])
      [] a = 2 /\ s.members = 2 /\ s.live = 0 -> Record([s EXCEPT !.live = 1])
      [] a = 3 /\ s.live = 1 /\ s.stage = 0 ->
          Record([s EXCEPT !.stage = 1, !.basis = 9+s.longer, !.held = 1, !.due = 4])
      [] a = 4 /\ s.live = 1 /\ s.longer = 0 -> Record([s EXCEPT !.longer = 1])
      [] a = 5 /\ s.stage = 1 ->
          Record([s EXCEPT !.stage = 2, !.total = 9+s.basis, !.yes = 9, !.fans = 1, !.due = @-1])
      [] a = 6 /\ s.stage = 2 /\ s.vote = 0 ->
          Record([s EXCEPT !.vote = 1, !.yes = @+s.basis, !.fans = 2, !.due = @-1])
      [] a = 7 /\ s.stage = 2 /\ s.vote = 0 ->
          Record([s EXCEPT !.vote = 2, !.no = s.basis, !.due = @-1])
      [] a = 9 /\ s.stage = 2 ->
          Record([s EXCEPT !.stage = IF Pass(s) THEN 3 ELSE 4, !.held = 0,
                           !.due = IF Pass(s) THEN 1 ELSE 0, !.lost = IF Pass(s) THEN 0 ELSE 1])
      [] a = 11 /\ s.stage = 3 /\ s.rev = 0 ->
          Record([s EXCEPT !.stage = 5, !.fee = 2, !.rev = 1, !.due = @-1])
      [] OTHER -> Reject(s)
\* 8 outsider ballot, 10 premature execution, 12 stale continuation.
GraphLabel(a) == <<a>>
GraphResult(result) == <<result.reply>>
GraphProject(s) == <<s.members,s.live,s.longer,s.stage,s.basis,s.vote,s.total,s.yes,
                    s.no,s.fans,s.fee,s.rev,s.held,s.lost,s.written,s.due>>
GraphInvariant(s) ==
    /\ s.yes+s.no <= s.total /\ s.fee = 1+s.rev
    /\ (s.stage \in {3,5} => Pass(s))
    /\ (s.stage = 4 => ~Pass(s))
    /\ s.due = CASE s.stage = 1 -> 4
                  [] s.stage = 2 -> IF s.vote = 0 THEN 3 ELSE 2
                  [] s.stage = 3 -> 1
                  [] OTHER -> 0
    /\ (s.stage >= 2 => s.total = 9+s.basis)
==============================================================================
