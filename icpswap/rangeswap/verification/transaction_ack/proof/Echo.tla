------------------------------- MODULE Echo -------------------------------
EXTENDS Naturals, Sequences, FiniteSets
CONSTANT Fault
VARIABLE x
(* A bounded model of one completed page with physical IDs distinct from
   completion sequence. The last row can be indexed but not yet visible.
   Equal owner request IDs deliberately provide no uniqueness. *)
Slots == 1..3
Row(i) == [seq |-> i, tx |-> 4-i, request |-> 1, body |-> 10*i]
Stored == [i \in Slots |-> Row(i)]
Bad == { [Row(1) EXCEPT !.seq = 0], [Row(1) EXCEPT !.seq = 2],
         [Row(1) EXCEPT !.body = 0], [Row(2) EXCEPT !.request = 2],
         [Row(2) EXCEPT !.tx = 3], [Row(2) EXCEPT !.seq = 4] }
Good == {Row(i) : i \in Slots}
Pages == {<<>>} \cup {<<r>> : r \in Bad \cup Good}
         \cup {<<r,t>> : r \in Good \cup Bad, t \in Good \cup Bad}
         \cup {<<Row(1),Row(1),Row(2)>>}
Numbers(s) == {s[j].seq : j \in 1..Len(s)}
ExactSet == {Stored[i] : i \in 1..x.visible}
Matches(r) ==
  IF r.seq \notin Slots THEN FALSE
  ELSE LET old == x.archive[r.seq]
       IN /\ (r.seq <= x.visible \/ Fault = "future")
          /\ (r.body = old.body \/ Fault = "body")
          /\ (r.tx = old.tx \/ Fault = "physical")
          /\ (r.request = old.request \/ Fault = "request")
Check(s) ==
  IF Fault = "first" /\ Len(s) > 0 THEN Matches(s[1])
  ELSE \A j \in 1..Len(s) : Matches(s[j])
Init ==
  x = [archive |-> Stored, visible |-> 2, pending |-> Slots, total |-> 0,
       wrong |-> FALSE, replay |-> FALSE, mixed |-> FALSE, hidden |-> FALSE,
       wrongSource |-> FALSE, reserved |-> 97]
Echo(s,auth) ==
  LET source == auth = "ok" \/ auth = Fault
      ok == source /\ (Len(s) <= 2 \/ Fault = "size") /\ Check(s)
      must == auth = "ok" /\ Len(s) <= 2 /\ (\A i \in 1..Len(s) : s[i] \in ExactSet)
      drop == IF ok THEN Numbers(s)
              ELSE IF Fault = "prefix" /\ Len(s) = 2 /\ Matches(s[1]) THEN {s[1].seq}
              ELSE {}
      expected == IF must THEN x.pending \ Numbers(s) ELSE x.pending
      unique == Cardinality(x.pending \cap drop)
      add == IF Fault = "repeat" THEN Cardinality(drop)
             ELSE IF ok /\ Fault = "duplicate" THEN Len(s) ELSE unique
  IN x' = [x EXCEPT
       !.pending = @ \ drop,
       !.total = @ + add,
       !.wrong = @ \/ (ok # must) \/ (expected # (x.pending \ drop)),
       !.replay = ok /\ Len(s) > 0 /\ unique = 0,
       !.mixed = ~ok /\ Len(s) = 2 /\ s[1] \in ExactSet /\ s[2] \in Bad,
       !.hidden = ~ok /\ 3 \in Numbers(s) /\ x.visible = 2,
       !.wrongSource = ~ok /\ auth # "ok" /\ Len(s) = 1 /\ s[1] \in ExactSet,
       !.archive = IF ok /\ Fault = "erase" THEN [i \in Slots |-> Row(1)] ELSE @,
       !.reserved = IF ok /\ Fault = "spend" THEN 0 ELSE @]
Next ==
  \/ x' = [x EXCEPT !.visible = 3]
  \/ \E s \in Pages : Echo(s,"ok")
  \/ \E a \in {"pool","generation","revoked","pause"} : Echo(<<Row(1)>>,a)
Spec == Init /\ [][Next]_<<x>>
Atomic ==
  /\ ~x.wrong /\ x.archive = Stored /\ x.reserved = 97
  /\ x.total + Cardinality(x.pending) = 3
  /\ Slots \ (1..x.visible) \subseteq x.pending
NeverSparse == 1 \notin x.pending \/ 2 \in x.pending
NeverMixed == ~x.mixed
NeverRepeat == ~x.replay
NeverFuture == ~x.hidden
NeverForeign == ~x.wrongSource
NeverEmpty == x.pending # {}
=============================================================================
