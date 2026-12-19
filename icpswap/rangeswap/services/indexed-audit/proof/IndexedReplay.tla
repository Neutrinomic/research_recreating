----------------------------- MODULE IndexedReplay ----------------------------
EXTENDS Naturals, Sequences
R == INSTANCE Rechain
CONSTANT Bug
VARIABLES source, cursor, local, result
vars == <<source,cursor,local,result>>
Initial == [rows |-> 0]
Owners == <<"rows">>
Reduce(owner, old, a) == R!Accept(old + a.add)
History == <<[add |-> 1, kind |-> "Initial", height |-> 0], [add |-> 0, kind |-> "Initial", height |-> 0],
             [add |-> 1, kind |-> "Continued", height |-> 2], [add |-> 1, kind |-> "Expanded", height |-> 3], [add |-> 1, kind |-> "Expanded", height |-> 4]>>
Init ==
    /\ source = R!Start(Initial) /\ local = 0 /\ cursor = 0 /\ result = "Open"
Write ==
    /\ Len(source.history) < 5
    /\ source' = R!Dispatch(source, Owners, History[Len(source.history)+1], Reduce, TRUE, FALSE).state
    /\ UNCHANGED <<cursor,local,result>>
Read ==
    /\ Len(source.history) = 5 /\ cursor < 5 /\ result = "Open"
    /\ \E n \in {cursor, cursor+1}, legacy \in BOOLEAN :
      LET event == source.history[cursor+1]
          wrongHeight == event.kind # "Initial" /\ event.height # n
          downgrade == cursor = 4 /\ legacy
          wrong == wrongHeight \/ downgrade
          ignore == (wrongHeight /\ Bug = "SkipHeight") \/ (downgrade /\ Bug = "Downgrade")
      IN /\ cursor' = IF wrong THEN cursor ELSE cursor+1
         /\ local' = IF wrong THEN local ELSE local+event.add
         /\ result' = IF wrong THEN IF ignore THEN "AcceptedWrong" ELSE "Denied" ELSE "Open"
    /\ UNCHANGED source
Finish ==
    /\ result = "Open" /\ Len(source.history) = 5 /\ (cursor = 5 \/ Bug = "AllowPrefix")
    /\ result' = "Accepted" /\ UNCHANGED <<source,cursor,local>>
Done == /\ result # "Open" /\ UNCHANGED vars
Spec == Init /\ [][Write \/ Read \/ Finish \/ Done]_vars
SafeReplay ==
    /\ result # "AcceptedWrong"
    /\ (result = "Accepted" => cursor = 5 /\ local = source.memory.rows
                                  /\ R!Replays(Initial, Owners, Reduce, source))
NeverComplete == ~(result = "Accepted" /\ local = 4)
NeverWrongExpanded == ~(result = "Denied" /\ cursor = 3)
NeverWrong == ~(result = "Denied" /\ cursor = 2)
===============================================================================
