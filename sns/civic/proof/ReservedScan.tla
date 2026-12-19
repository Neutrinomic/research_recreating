------------------------------ MODULE ReservedScan ----------------------------
EXTENDS Naturals, FiniteSets
IC == INSTANCE ICRules
CONSTANT Fault
\* One withdrawal and one merge, no ordinary journal slots. Each has one reserved outcome.
\* A scan has a trusted initial prefix (possibly empty) and a discardable
\* suffix of replicated reads. A cache entry cannot authorize a transfer.
VARIABLES authenticated, refunded, committed, hit, pc, left, seen, booked, held, reserved, lost, later, stale, proof, journal
vars == <<authenticated,refunded,committed,hit,pc,left,seen,booked,held,reserved,lost,later,stale,proof,journal>>
Owners == {1,2}
Interval(i) == 1..committed[i]
Init ==
    /\ authenticated \in BOOLEAN /\ refunded=FALSE
    /\ committed=[i \in Owners |-> IF i=1 THEN 3 ELSE 2]
    /\ hit \in [Owners -> 0..3] /\ hit[2]<=2
    /\ pc=[i \in Owners |-> "Check"] /\ left=committed
    /\ seen=[i \in Owners |-> {}] /\ booked=[i \in Owners |-> 0]
    /\ proof=[i \in Owners |-> "None"] /\ journal=[i \in Owners |-> 0]
    /\ held=Owners /\ reserved=2 /\ lost=FALSE /\ later=FALSE /\ stale=FALSE
MinterAvailable ==
    /\ ~authenticated /\ authenticated'=TRUE
    /\ UNCHANGED <<refunded,committed,hit,pc,left,seen,booked,held,reserved,lost,later,stale,proof,journal>>
Cached == {i \in held : left[i]<committed[i]}
Check(i) ==
    /\ UNCHANGED <<authenticated,refunded>>
    /\ (i=1 \/ authenticated \/ Fault="NoIssuer")
    /\ pc[i]="Check" /\ pc'=[pc EXCEPT ![i]="Read"]
    /\ UNCHANGED <<committed,hit,left,seen,booked,held,reserved,lost,later,stale,proof,journal>>
Read(i) ==
    /\ UNCHANGED <<authenticated,refunded>>
    /\ pc[i]="Read" /\ left[i]>0
    /\ LET match == hit[i]=left[i]
           last == left[i]=1
       IN /\ (match \/ last \/ Fault#"NoRoom")
          /\ seen'=[seen EXCEPT ![i]=IF Fault="Reset" /\ ~last /\ ~match THEN {} ELSE @ \cup {left[i]}]
          /\ IF match \/ last THEN
               /\ pc'=[pc EXCEPT ![i]="Settle"]
               /\ proof'=[proof EXCEPT ![i]=IF match THEN "Receipt" ELSE "Absent"]
               /\ UNCHANGED <<left,reserved>>
             ELSE /\ pc'=[pc EXCEPT ![i]="Check"]
                  /\ left'=[left EXCEPT ![i]=CASE Fault="Reset" -> committed[i]
                       [] Fault="Skip" /\ @=3 -> 1 [] OTHER -> @-1]
                  /\ reserved'=IF Fault="Spend" THEN reserved-1 ELSE reserved
                  /\ UNCHANGED proof
    /\ UNCHANGED <<committed,hit,booked,held,lost,later,stale,journal>>
Lose(i) ==
    /\ UNCHANGED <<authenticated,refunded>>
    /\ pc[i]="Check" /\ left[i]<committed[i] /\ ~lost /\ lost'=TRUE
    /\ seen'=[seen EXCEPT ![i]={}]
    /\ left'=[left EXCEPT ![i]=IF Fault="Unbacked" THEN @ ELSE committed[i]]
    /\ UNCHANGED <<committed,hit,pc,booked,held,reserved,later,stale,proof,journal>>
Append ==
    /\ UNCHANGED <<authenticated,refunded>>
    /\ ~later /\ later'=TRUE
    /\ left'=IF Fault="MoveTip" THEN committed ELSE left
    /\ UNCHANGED <<committed,hit,pc,seen,booked,held,reserved,lost,stale,proof,journal>>
Settle(i) ==
    /\ UNCHANGED authenticated
    /\ refunded'=IF i=2 THEN ((proof[2]="Absent") # (Fault="WrongRestore")) ELSE refunded
    /\ pc[i]="Settle" /\ i \in held /\ pc'=[pc EXCEPT ![i]="Done"]
    /\ booked'=[booked EXCEPT ![i]=IF proof[i]="Receipt" THEN 1 ELSE 0]
    /\ held'=held \ {i} /\ reserved'=reserved-1
    /\ journal'=[journal EXCEPT ![i]=@+1]
    /\ UNCHANGED <<committed,hit,left,seen,lost,later,stale,proof>>
Reconcile(i) ==
    /\ UNCHANGED <<authenticated,refunded>>
    /\ i \in held /\ hit[i]>0 /\ pc'=[pc EXCEPT ![i]="Done"]
    /\ booked'=[booked EXCEPT ![i]=1] /\ held'=held \ {i} /\ reserved'=reserved-1
    /\ journal'=[journal EXCEPT ![i]=@+1]
    /\ proof'=[proof EXCEPT ![i]="Receipt"]
    /\ UNCHANGED <<committed,hit,left,seen,lost,later,stale>>
Race(i) ==
    /\ UNCHANGED <<authenticated,refunded>>
    /\ pc[i]="Done" /\ ~stale /\ stale'=TRUE
    /\ journal'=IF Fault="Replay" THEN [journal EXCEPT ![i]=@+1] ELSE journal
    /\ UNCHANGED <<committed,hit,pc,left,seen,booked,held,reserved,lost,later,proof>>
Next == MinterAvailable \/ Append \/ (\E i \in Owners: Check(i) \/ Read(i) \/ Lose(i) \/ Settle(i) \/ Reconcile(i) \/ Race(i)) \/ UNCHANGED vars
Service ==
    /\ Init /\ [][Next]_vars /\ WF_vars(MinterAvailable)
    /\ \A i \in Owners:
        /\ (Fault#"NoOwner" => WF_vars(Check(i)))
        /\ (Fault#"NoLedger" => WF_vars(Read(i)))
        /\ (Fault#"NoSeal" => WF_vars(Settle(i)))
HeldUntilProof ==
    /\ reserved=Cardinality(held)
    /\ (pc[2]="Read" => authenticated)
    /\ refunded=(2 \notin held /\ hit[2]=0)
    /\ Cardinality(Cached)<=reserved
    /\ \A i \in Owners:
         /\ journal[i]=(IF i \in held THEN 0 ELSE 1)
         /\ booked[i]=(IF i \notin held /\ hit[i]>0 THEN 1 ELSE 0)
         /\ (i \in held => pc[i]#"Done")
         /\ (proof[i]="Absent" => hit[i]=0 /\ seen[i]=Interval(i))
         /\ (proof[i]="None" => seen[i]=Interval(i) \ (1..left[i]))
         /\ (proof[i]="Receipt" => hit[i]>0)
Resolved == <>(held={})
NeverFull == ~(Cached=Owners /\ proof[1]="None" /\ proof[2]="None")
NeverMint == ~(held={} /\ hit[2]=2 /\ booked[2]=1 /\ ~refunded)
NeverRestore == ~(held={} /\ hit[1]=1 /\ refunded /\ authenticated)
NeverBoth == ~(held={} /\ hit[1]=0 /\ hit[2]=0)
NeverAfterLoss == ~(held={} /\ lost /\ hit[1]=0 /\ hit[2]=1 /\ later)
NeverRace == ~(held={} /\ stale /\ hit[1]=3 /\ hit[2]=2)
NeverMixed == ~(held={} /\ hit[1]=1 /\ hit[2]=0 /\ ~lost)
NeverResume == ~(pc[2]="Settle" /\ proof[2]="Absent" /\ committed[2]=2)
=============================================================================
