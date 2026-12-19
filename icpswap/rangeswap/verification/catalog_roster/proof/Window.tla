------------------------------ MODULE Window ------------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES prior, count, scanned, reads, pc, cursor
vars == <<prior,count,scanned,reads,pc,cursor>>
\* Summarize all completed phases by their combined count. A valid registry
\* has at most 128 generations. Include one excess generation as a control.
\* A last creation at Top abstracts the greatest allowed u64 key.
Cap == 128
Width == 32
Top == 999
Key(n) == IF n=0 THEN 0 ELSE IF n=count THEN Top ELSE 2*n
Init ==
    /\ prior \in 0..Cap /\ count \in 0..(Cap+1-prior)
    /\ scanned=0 /\ reads=0 /\ pc="query" /\ cursor=0
Read ==
    /\ pc="query"
    /\ LET remaining == count-scanned
           n == IF remaining<Width THEN remaining ELSE Width
           finish == scanned+n
           limit == CASE Fault="Excess" -> Cap+1 [] Fault="Early" -> Cap-1 [] OTHER -> Cap
           fits == prior+finish<=limit
           stop == n<Width \/ (Fault="Probe" /\ finish=count)
       IN /\ scanned'=IF fits THEN finish ELSE scanned
          /\ cursor'=IF fits THEN Key(finish) ELSE cursor
          /\ pc'=IF ~fits THEN "refuse" ELSE IF stop THEN "complete" ELSE "query"
    /\ reads'=reads+1 /\ UNCHANGED <<prior,count>>
Next == Read \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
WindowSafe ==
    /\ cursor=Key(scanned) /\ scanned<=count /\ prior+scanned<=Cap
    /\ reads<=5
    /\ (pc="refuse" => prior+count>Cap)
    /\ (pc="query" => scanned=reads*Width)
    /\ (pc="complete" => scanned=count /\ reads=1+(count \div Width))
Never128 == ~(pc="complete" /\ count=128 /\ reads=5 /\ cursor=Top)
NeverSplit == ~(pc="complete" /\ prior=96 /\ count=32 /\ reads=2)
NeverExcess == ~(pc="refuse" /\ prior=0 /\ count=129 /\ scanned=128 /\ reads=5)
=============================================================================
