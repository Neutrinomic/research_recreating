------------------------------ MODULE Pages ------------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Fault
VARIABLES flavor, size, seed, pc, after, seen, shown, calls
vars == <<flavor,size,seed,pc,after,seen,shown,calls>>
\* Key is a stand-in for an ordered principal. The gap after 64 permits
\* a legal cursor which does not coincide with any retained key.
Max == 128
Key(i) == IF i<=64 THEN i ELSE 64+2*(i-64)
Rank(k) == IF k<=64 THEN k ELSE IF k>=192 THEN Max ELSE 64+((k-64) \div 2)
Active(i) == CASE flavor=1 -> i>64
               [] flavor=2 -> FALSE
               [] flavor=3 -> i%2=1
               [] OTHER -> TRUE
Expected(i) == CASE flavor=1 -> IF i<=64 THEN 0 ELSE i-64
                 [] flavor=2 -> 0
                 [] flavor=3 -> (i+1) \div 2
                 [] OTHER -> i
Valid == flavor#0 /\ size \in 1..64
Init ==
    /\ flavor \in 0..4 /\ size \in 0..65 /\ seed \in {0,64,65,192}
    /\ pc="init" /\ after=seed /\ seen=0 /\ shown=0 /\ calls=0
Open ==
    /\ pc="init" /\ pc'=IF Valid \/ Fault="Accept" THEN "scan" ELSE "refused"
    /\ UNCHANGED <<flavor,size,seed,after,seen,shown,calls>>
Read ==
    /\ pc="scan" /\ Valid
    /\ LET start == Rank(after)
           last == IF start+size>Max THEN Max ELSE start+size
           matches == {i \in (start+1)..last : Active(i)}
           more == last<Max /\ (Fault#"Hidden" \/ matches#{})
           token == IF Fault="Count" THEN last ELSE Key(last)
       IN /\ after'=IF more THEN token ELSE 0
          /\ seen'=seen+(last-start)
          /\ shown'=shown+Cardinality(matches)
          /\ calls'=calls+1
          /\ pc'=IF more THEN "scan" ELSE "done"
    /\ UNCHANGED <<flavor,size,seed>>
Next == Open \/ Read \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
PagesSafe ==
    /\ (pc#"init" => (pc="refused") = ~Valid)
    /\ LET endRank == Rank(seed)+seen
       IN /\ endRank<=Max /\ shown=Expected(endRank)-Expected(Rank(seed))
          /\ (pc="scan" =>
                /\ Rank(after)=endRank
                /\ (calls>0 => endRank<Max /\ after=Key(endRank)))
          /\ (pc="done" => endRank=Max /\ after=0 /\ calls \in 1..128)
          /\ (pc="refused" => calls=0 /\ seen=0 /\ shown=0)
NeverFirstEmpty == ~(pc="scan" /\ seed=0 /\ size=64 /\ flavor=1 /\ after=64 /\ seen=64 /\ shown=0)
NeverSecond == ~(pc="done" /\ seed=0 /\ size=64 /\ flavor=1 /\ seen=128 /\ shown=64 /\ calls=2)
NeverAll == ~(pc="done" /\ seed=0 /\ size=1 /\ flavor=4 /\ seen=128 /\ shown=128 /\ calls=128)
NeverGap == ~(pc="done" /\ seed=65 /\ size=64 /\ flavor=3 /\ seen=64 /\ shown=32)
NeverRejected == ~(pc="refused" /\ flavor=1 /\ size=65)
=============================================================================
