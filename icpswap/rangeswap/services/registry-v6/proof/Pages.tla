----------------------------- MODULE Pages -----------------------------
EXTENDS Integers, Sequences
Q == INSTANCE ICQuery
R == INSTANCE Rechain
CONSTANT Bug
VARIABLES sample, cursor, seen, outcome, fault, reply
vars == <<sample,cursor,seen,outcome,fault,reply>>

\* Each sample pins a trusted prefix by length. Block i has abstract tag
\* i+1, with 0 for no parent. Only projected indices leave the query.
Cap == 131072
Size(n,count) == IF count=-1 THEN IF n<5000 THEN n ELSE 5000
                 ELSE IF n<count THEN n ELSE count
Samples == {<<0,-1,8>>, <<6,0,1>>, <<2,-1,1>>, <<6,Cap,8>>, <<4,Cap+1,1>>,
            <<11,5,2>>, <<10,9,8>>, <<5001,-1,8>>, <<Cap,2,1>>}
N == sample[1]
Count == sample[2]
Limit == sample[3]
Window == Size(N,Count)
IndexSeq(start,n) == [i \in 1..n |-> start+i-1]
Cursor(height,size,k) ==
    [registry |-> 1, revision |-> height, tip |-> height,
     window |-> size, offset |-> k, previous |-> height-size+k]
Init ==
    /\ sample \in Samples /\ cursor=Cursor(N,Window,0)
    /\ seen= <<>> /\ outcome="open" /\ fault="ok" /\ reply= <<>>

\* Between calls an ordinary committed action can increase the pinned
\* prefix by one. Simulate revoked authority separately from that append.
Reduce(owner,n,step) == R!Accept(n+step)
Query(f) ==
    LET initial == R!Start([registry |-> N])
        added == R!Dispatch(initial,<<"registry">>,1,Reduce,TRUE,FALSE)
        state == IF f="append" THEN added.state ELSE initial
        wasm == [height |-> state.memory.registry,
                 gov |-> IF f="revoke" THEN 5 ELSE 3]
        image == [i \in {1} |-> Q!Image(1,TRUE,wasm)]
    IN Q!Enter("Spec",image,"query",1,IF f="caller" THEN 4 ELSE 3,"ordinary")

Alter(f) ==
    CASE f="registry" -> [cursor EXCEPT !.registry=2]
      [] f="revision" -> [cursor EXCEPT !.revision=@+1]
      [] f="tip" -> [cursor EXCEPT !.tip=@+1]
      [] f="window" -> [cursor EXCEPT !.window=@+1]
      [] f="offset" -> [cursor EXCEPT !.offset=0]
      [] f="previous" -> [cursor EXCEPT !.previous=@+1]
      [] OTHER -> cursor
Faults ==
    {"ok","caller","zero","nine"}
    \cup (IF Window>0 THEN {"missing","body"} ELSE {})
    \cup (IF Window-Len(seen) \in 1..Limit THEN {"terminal"} ELSE {})
    \cup (IF seen= <<>> THEN {} ELSE
              {"registry","revision","tip","window","offset","previous","revoke"}
              \cup (IF N<Cap THEN {"append"} ELSE {}))

Read(f) ==
    /\ outcome="open"
    /\ LET q == Query(f)
           n == q.work.height
           c == Alter(f)
           size == Size(n,Count)
           k == c.offset
           limit == CASE f="zero" -> 0 [] f="nine" -> 9 [] OTHER -> Limit
           len == IF limit<size-k THEN limit ELSE size-k
           start == n-size+k
           final == k+len=size
           allowed == q.sender=q.work.gov \/ Bug="authority"
           valid == (limit \in 1..8 /\ Count<=Cap) \/ Bug="bounds"
           fresh == seen= <<>> \/
                (/\ (c.registry=q.target \/ Bug="registry")
                 /\ ((c.revision=n /\ c.tip=n) \/ Bug="revision")
                 /\ ((c.window=size /\ k>0 /\ k<size) \/ Bug="cursor")
                 /\ (c.previous=start \/ Bug="previous"))
           body == f \notin {"missing","body"} \/ Bug="body"
           last == IF f="terminal" THEN start+len+1 ELSE start+len
           complete == ~final \/ last=n \/ Bug="terminal"
           accepted == allowed /\ valid /\ fresh /\ body /\ complete
           rows == IndexSeq(start,len)
       IN /\ fault'=f
          /\ reply'=IF accepted THEN IF Bug="reverse" THEN [i \in 1..len |-> rows[len+1-i]] ELSE rows
                     ELSE IF Bug="partial" /\ f="missing" /\ len>1
                          THEN SubSeq(rows,1,len-1) ELSE <<>>
          /\ outcome'=IF ~allowed THEN "unauthorized" ELSE IF ~accepted THEN "refused"
                      ELSE IF final THEN "done" ELSE "more"
          /\ seen'=IF accepted THEN seen \o reply' ELSE seen
          /\ cursor'=IF accepted /\ ~final THEN Cursor(n,size,k+len) ELSE cursor
    /\ UNCHANGED sample
Continue ==
    /\ outcome="more" /\ Window<5000 /\ outcome'="open"
    /\ UNCHANGED <<sample,cursor,seen,fault,reply>>
Next == (\E f \in Faults : Read(f)) \/ Continue \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

PrivateWindow ==
    /\ seen=IndexSeq(N-Window,Len(seen))
    /\ (outcome \in {"refused","unauthorized"} => reply= <<>>)
    /\ (outcome="unauthorized") = (fault \in {"caller","revoke"})
    /\ (outcome \in {"more","done"} =>
          /\ Count<=Cap /\ fault="ok"
          /\ Len(reply)<=8 /\ Len(seen)<=Window)
    /\ (outcome="done" => Len(seen)=Window /\ (Window>0 => Len(reply)>0))
    /\ (outcome="more" => Len(reply)=Limit /\ Len(seen)<Window
                         /\ cursor=Cursor(N,Window,Len(seen)))
    /\ (outcome="refused" => fault#"ok" \/ Count>Cap)

NeverEmpty == ~(outcome="done" /\ N>0 /\ Window=0)
NeverDefault == ~(outcome="more" /\ N=5001 /\ reply=IndexSeq(1,8))
NeverFull == ~(outcome="done" /\ N=11 /\ Len(seen)=5 /\ Len(reply)=1)
NeverRevoked == ~(outcome="unauthorized" /\ fault="revoke")
NeverAppended == ~(outcome="refused" /\ fault="append")
NeverInterrupted == ~(outcome="refused" /\ fault="missing" /\ Len(seen)>0)
NeverEndMismatch == ~(outcome="refused" /\ fault="terminal")
==========================================================================
