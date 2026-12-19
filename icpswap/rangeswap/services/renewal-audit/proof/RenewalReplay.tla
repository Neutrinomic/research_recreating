--------------------------- MODULE RenewalReplay ---------------------------
EXTENDS Naturals, Sequences
R == INSTANCE Rechain
CONSTANT Bug
VARIABLES source, cursor, local, result
vars == <<source,cursor,local,result>>

\* One owner of the recorded book. No receipt may overwrite an ordinary
\* record, a second customer's record, or the other asset's record.
Owners == <<"book">>
\* A small ordered sentinel stands for exhausted u64::MAX.
Max == 3
A(person,kind,asset,id,paid) ==
   [person |-> person, kind |-> kind, asset |-> asset, id |-> id, paid |-> paid]
History == <<A(0,0,0,1,1), A(0,0,0,Max,0), A(1,0,0,1,1), A(1,0,0,Max,0),
             A(0,7,0,1,0), A(0,7,1,1,1), A(0,7,0,2,1), A(1,7,0,1,1)>>
Initial == [book |-> [rows |-> <<>>, high |-> [o \in 0..1 |-> 0],
                       next |-> [k \in (0..1) \X (0..1) |-> 1]]]
Key(a) == <<a.person,a.kind,a.asset,a.id>>
Reduce(owner,b,a) ==
   LET k == <<a.person,a.asset>>
       append == Append(b.rows,a)
   IN IF a.kind = 0 /\ b.high[a.person] < a.id
      THEN R!Accept([b EXCEPT !.rows = append, !.high[a.person] = a.id])
      ELSE IF a.kind = 7 /\ b.high[a.person] = Max /\ b.next[k] = a.id
      THEN R!Accept([b EXCEPT !.rows = append, !.next[k] = @ + 1])
      ELSE R!Refuse("wrong sequence")
Index(a) == IF Bug = "AliasAsset" THEN <<a.person,a.kind,0,a.id>>
            ELSE IF Bug = "AliasOwner" THEN <<0,a.kind,a.asset,a.id>>
            ELSE IF Bug = "AliasOrdinary" THEN <<a.person,0,a.asset,a.id>>
            ELSE Key(a)
Init == /\ source = R!Start(Initial) /\ local = Initial
        /\ cursor = 0 /\ result = "Open"
Write ==
    /\ Len(source.history) < Len(History)
    /\ source' = R!Dispatch(source, Owners, History[Len(source.history)+1], Reduce, TRUE, FALSE).state
    /\ UNCHANGED <<cursor,local,result>>
Ready == Len(source.history) = Len(History) /\ result = "Open"
Read ==
    /\ Ready /\ cursor < Len(History)
    /\ \E fault \in {"OK","Gap","Unverified"} :
       LET original == source.history[cursor+1]
           changed == fault = "Gap" /\ original.kind = 7
           action == IF changed THEN [original EXCEPT !.id = @+1] ELSE original
           step == R!Transition(local,Owners,action,Reduce,FALSE)
           trusted == fault # "Unverified" \/ Bug = "Unverified"
           allow == (step.kind = "commit" /\ trusted) \/ (changed /\ Bug = "Gap")
       IN /\ cursor' = IF allow THEN cursor+1 ELSE cursor
          /\ local' = IF allow THEN step.state ELSE local
          /\ result' = IF ~allow THEN "Denied"
                        ELSE IF changed \/ fault = "Unverified" THEN "AcceptedWrong"
                        ELSE "Open"
    /\ UNCHANGED source
Finish ==
    /\ Ready /\ (cursor = Len(History) \/ Bug = "Prefix")
    /\ result' = "Accepted" /\ UNCHANGED <<source,cursor,local>>
Done == /\ result # "Open" /\ UNCHANGED vars
Spec == Init /\ [][Write \/ Read \/ Finish \/ Done]_vars
SafeReplay ==
    /\ result # "AcceptedWrong"
    /\ \A i,j \in DOMAIN local.book.rows :
         (Index(local.book.rows[i]) = Index(local.book.rows[j])) => i = j
    /\ (result = "Accepted" => /\ cursor = Len(History) /\ local = source.memory
                                   /\ R!Replays(Initial, Owners, Reduce, source))
NeverPaid == ~(result = "Accepted" /\ local.book.next[<<0,0>>] = 3
                /\ local.book.high[0] = Max /\ local.book.rows[7].paid = 1)
NeverSharedNumber == ~(cursor = 6 /\ local.book.rows[5].id = local.book.rows[6].id)
NeverRefused == ~(cursor = 4 /\ result = "Denied")
=============================================================================
