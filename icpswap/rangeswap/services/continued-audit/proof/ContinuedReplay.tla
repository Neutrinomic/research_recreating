----------------------------- MODULE ContinuedReplay ----------------------------
EXTENDS Naturals, Sequences
R == INSTANCE Rechain
CONSTANT Bug
VARIABLES source, cursor, local, result
vars == <<source,cursor,local,result>>
Initial == [rows |-> 0]
Owners == <<"rows">>
Reduce(owner, old, a) == R!Accept(old + a.add)
History == <<[add |-> 1, height |-> 0], [add |-> 0, height |-> 0],
             [add |-> 1, height |-> 2], [add |-> 1, height |-> 3]>>
Init ==
    /\ source = R!Start(Initial) /\ local = 0 /\ cursor = 0 /\ result = "Open"
Write ==
    /\ Len(source.history) < 4
    /\ source' = R!Dispatch(source, Owners, History[Len(source.history)+1], Reduce, TRUE, FALSE).state
    /\ UNCHANGED <<cursor,local,result>>
Read ==
    /\ Len(source.history) = 4 /\ cursor < 4 /\ result = "Open"
    /\ \E n \in {cursor, cursor+1} :
      LET event == source.history[cursor+1]
          wrong == cursor >= 2 /\ event.height # n
      IN /\ cursor' = IF wrong THEN cursor ELSE cursor+1
         /\ local' = IF wrong THEN local ELSE local+event.add
         /\ result' = IF wrong THEN IF Bug = "SkipHeight" THEN "AcceptedWrong" ELSE "Denied" ELSE "Open"
    /\ UNCHANGED source
Finish ==
    /\ result = "Open" /\ Len(source.history) = 4 /\ (cursor = 4 \/ Bug = "AllowPrefix")
    /\ result' = "Accepted" /\ UNCHANGED <<source,cursor,local>>
Done == /\ result # "Open" /\ UNCHANGED vars
Spec == Init /\ [][Write \/ Read \/ Finish \/ Done]_vars
SafeReplay ==
    /\ result # "AcceptedWrong"
    /\ (result = "Accepted" => cursor = 4 /\ local = source.memory.rows
                                  /\ R!Replays(Initial, Owners, Reduce, source))
NeverComplete == ~(result = "Accepted" /\ local = 3)
NeverWrong == ~(result = "Denied" /\ cursor = 2)
===============================================================================
