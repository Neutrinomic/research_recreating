--------------------------- MODULE OwnerHistory ---------------------------
EXTENDS Naturals, Sequences, FiniteSets
CONSTANT Bug
VARIABLES log, marks
v == <<log,marks>>
People == {"Ada","Bo"}
Readers == People \cup {"Guest"}
Ids == 1..3
Init == /\ log = <<>> /\ marks = [p \in Readers |-> 0]
Admit(p,id,op) ==
  /\ id > marks[p]
  /\ (op = "Execute" => id = marks[p]+1)
  /\ marks' = [marks EXCEPT ![p] = id]
  /\ log' = Append(log,[p |-> p, id |-> id, op |-> op, paid |-> op = "Direct"])
Next == (\E p \in People, id \in Ids, op \in {"Direct","Cancel","Execute"} : Admit(p,id,op))
        \/ UNCHANGED v
Spec == Init /\ [][Next]_v

Public(r) == [id |-> r.id, op |-> r.op, automatic |-> r.op = "Execute", settled |-> r.paid]
Private(r) == [Public(r) EXCEPT !.automatic = IF Bug = "Manual" THEN FALSE ELSE @,
                                !.settled = IF Bug = "Early" THEN TRUE ELSE @]
Page(p,after) ==
  LET Keep(r) == (p = r.p \/ Bug = "Leak") /\ (r.id > after \/ (Bug = "Repeat" /\ r.id = after))
      rows == SelectSeq(log, Keep)
  IN [i \in 1..(IF Len(rows)>2 THEN 2 ELSE Len(rows)) |-> Private(rows[i])]
Missing == [id |-> 0, op |-> "None", automatic |-> FALSE, settled |-> FALSE]
Read(p,id) ==
  LET rows == Page(p,id-1)
  IN IF Len(rows)>0 /\ (rows[1].id = id \/ Bug = "Gap") THEN rows[1] ELSE Missing

OwnerBound ==
  /\ \A p \in Readers, id \in Ids :
       LET source == {i \in DOMAIN log : log[i].p=p /\ log[i].id=id}
       IN IF source = {} THEN Read(p,id) = Missing
          ELSE \A i \in source : Read(p,id) = Public(log[i])
  /\ \A p \in Readers, after \in 0..3 :
       LET rows == Page(p,after)
           matches == {i \in DOMAIN log : log[i].p=p /\ log[i].id > after}
       IN /\ Len(rows) = (IF Cardinality(matches)>2 THEN 2 ELSE Cardinality(matches))
          /\ \A i \in DOMAIN rows : rows[i].id > after /\ rows[i].id <= marks[p]
                                    /\ rows[i] = Read(p,rows[i].id)
          /\ (Len(rows)=2 => rows[1].id < rows[2].id)
          /\ (Len(rows)>0 => ((rows[Len(rows)].id < marks[p]) = (Cardinality(matches)>2)))
NeverAuto == ~(marks["Ada"]=2 /\ Read("Ada",2)#Missing /\ Read("Ada",2).automatic)
NeverGap == ~(marks["Ada"]=3 /\ Read("Ada",2)=Missing /\ Read("Bo",2)#Missing)
NeverContinue == ~(Len(Page("Bo",0))=2 /\ Page("Bo",0)[2].id=2 /\ Len(Page("Bo",2))=1)
NeverDifferent == ~(marks["Ada"]=1 /\ marks["Bo"]=1 /\ Read("Ada",1)#Read("Bo",1))
==========================================================================
