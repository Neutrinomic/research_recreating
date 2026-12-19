----------------------------- MODULE Pages -----------------------------
EXTENDS Naturals, Sequences
CONSTANT Bug
VARIABLES pc, empty, rev, cancelled, fault, ids, sums, published
vars == <<pc, empty, rev, cancelled, fault, ids, sums, published>>

\* Pin one owner and one creation. A single observed change per source
\* represents any increase from that source's initial Rechain count.
\* Each source is checked through its own closing observation. There
\* is no claim of an atomic snapshot at publication.
Sources == {"pool", "registry"}
Base == [s \in Sources |-> 0]
Data == <<<<1, 4>>, <<6, 9>>>>
Owners(p) == IF empty THEN <<>> ELSE Data[p]
Total == IF empty THEN 0 ELSE 4
Fee(i) == <<i, 10-i>>
Sum(pair) == <<pair[1][1]+pair[2][1], pair[1][2]+pair[2][2]>>
Plus(a,b) == <<a[1]+b[1],a[2]+b[2]>>

\* Page size two. A response fault can affect either view of page two.
\* In the duplicate case both APIs incorrectly repeat the prior cursor.
Mine(p,f) == CASE f="caller" -> <<7, 11>>
               [] f="omitted" -> <<6>>
               [] f="duplicate" -> <<4, 9>>
               [] OTHER -> Owners(p)
Explicit(p,f) == IF f \in {"duplicate","omitted"} THEN Mine(p,f) ELSE Owners(p)
Earn(row) == <<Fee(row[1]),Fee(row[2])>>
Batch(row,f) ==
    LET amounts == Earn(row) IN
    [code |-> IF f="code" THEN 1 ELSE 0,
     ids |-> IF f="id" THEN <<row[2],row[1]>> ELSE row,
     amounts |-> IF f="row" THEN <<amounts[2],amounts[1]>> ELSE amounts,
     totals |-> IF f="total" THEN Plus(Sum(amounts),<<0,1>>) ELSE Sum(amounts)]
Guard(p,f) ==
    LET row == Mine(p,f) IN
    /\ (f # "interrupted" \/ Bug="interrupted")
    /\ (Len(row)=2 \/ Bug="omitted")
    /\ (row=Explicit(p,f) \/ Bug="caller")
    /\ (row[1] > (IF p=1 THEN 0 ELSE ids[Len(ids)]) \/ Bug="duplicate")
    /\ IF Len(row)=2 THEN
          LET batch == Batch(row,f) IN
             /\ (batch.code=0 \/ Bug="code")
             /\ (batch.ids=row \/ Bug="id")
             /\ (batch.amounts=Earn(row) \/ Bug="row")
             /\ (batch.totals=Sum(Earn(row)) \/ Bug="total")
       ELSE TRUE
Faults == {"ok","interrupted","caller","omitted","duplicate","code","id","row","total"}
Init == /\ pc="first" /\ empty \in BOOLEAN /\ rev=Base /\ cancelled=FALSE
        /\ fault="ok" /\ ids= <<>> /\ sums= <<0,0>> /\ published=FALSE
Drift(s) ==
    /\ pc \in {"first","second","closePool","closeRegistry"}
    /\ (s="registry" \/ pc # "closeRegistry")
    /\ rev[s]=0 /\ rev'=[rev EXCEPT ![s]=1]
    /\ UNCHANGED <<pc,empty,cancelled,fault,ids,sums,published>>
Cancel ==
    /\ pc # "done" /\ ~cancelled /\ cancelled'=TRUE
    /\ UNCHANGED <<pc,empty,rev,fault,ids,sums,published>>
Read(p,f) ==
    /\ pc=(IF p=1 THEN "first" ELSE "second")
    /\ fault'=f
    /\ LET row == Mine(p,f)
           ok == IF empty THEN row=Explicit(p,f) /\ Len(row)=0 ELSE Guard(p,f)
           done == empty \/ p=2
       IN /\ ids'=IF ok THEN ids \o row ELSE ids
          /\ sums'=IF ok /\ Len(row)=2 THEN Plus(sums,Sum(Earn(row))) ELSE sums
          /\ pc'=IF ~ok THEN "done" ELSE
                     IF done THEN "closePool" ELSE "second"
    /\ UNCHANGED <<empty,rev,cancelled,published>>
Close(s) ==
    /\ pc=(IF s="pool" THEN "closePool" ELSE "closeRegistry")
    /\ pc'=IF rev[s] # Base[s] /\ Bug # s THEN "done"
           ELSE IF s="pool" THEN "closeRegistry" ELSE "publish"
    /\ UNCHANGED <<empty,rev,cancelled,fault,ids,sums,published>>
Finish ==
    /\ pc="publish" /\ pc'="done"
    /\ published'=(~cancelled \/ Bug="cancel")
    /\ UNCHANGED <<empty,rev,cancelled,fault,ids,sums>>
Next == Read(1,"ok") \/ (\E f \in Faults : Read(2,f)) \/ Cancel
        \/ (\E s \in Sources : Drift(s) \/ Close(s)) \/ Finish \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

CompleteIncome ==
    /\ (published => /\ pc="done" /\ ~cancelled /\ rev=Base /\ fault="ok"
                     /\ Len(ids)=Total
                     /\ ids=IF empty THEN <<>> ELSE <<1,4,6,9>>
                     /\ sums=IF empty THEN <<0,0>> ELSE <<20,20>>)
    /\ (pc="done" /\ ~cancelled /\ rev=Base /\ fault="ok" => published)

NeverFull == ~(published /\ ~empty)
NeverEmpty == ~(published /\ empty)
NeverMismatch == ~(pc="done" /\ fault="row" /\ ~cancelled /\ rev=Base)
NeverInterrupted == ~(pc="done" /\ fault="interrupted" /\ ~cancelled /\ rev=Base)
NeverChanged == ~(pc="done" /\ rev # Base /\ ~cancelled /\ Len(ids)=4)
NeverCancelled == ~(pc="done" /\ rev=Base /\ cancelled /\ Len(ids)=4)
===============================================================================
