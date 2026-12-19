------------------------ MODULE ConnectedProjection -------------------------
EXTENDS Naturals, Sequences
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* Controller-approved source and catalog. The two A fills are identical
\* records. The exporter saves the sequence and source along with the value.
Source == <<"V5",17,"pool","owner","L0","L1",3000,60,"active">>
Standby == <<"catalog","V2","peer","C13">>
Fills == <<"A","A","B">>
Total == Len(Fills)
N == Len(s.rows)
Entry(i) == <<Source,i,Fills[i]>>
Prefix(i) == [j \in 1..i |-> Entry(j)]
Units(i) == IF i=3 THEN 2 ELSE 1
Volume(n) == <<0,1,2,4>>[n+1]
Live == s.stage \in {"C13","C14"}
Init ==
    s = [stage |-> "C13", rows |-> <<>>, volume |-> 0, ack |-> 0, saved |-> 0,
         pending |-> FALSE, interrupted |-> 0, late |-> FALSE, repeated |-> FALSE,
         snapshot |-> <<>>, reason |-> "", published |-> 5, private |-> 0,
         available |-> 400, reserved |-> 100, confirmed |-> 1, bad |-> FALSE]
Advance(r) == s'=r
Audit(r,ok) == Advance([r EXCEPT !.bad=(@ \/ ~ok)])
\* Catalog polling is independent of pushes. One record per import.
Poll ==
    /\ Live /\ ~s.pending /\ N<Total
    /\ Advance([s EXCEPT !.pending=TRUE])
Lose ==
    /\ Live /\ s.pending /\ s.interrupted=0
    /\ Advance([s EXCEPT !.pending=FALSE, !.interrupted=N+1])
Boundary(i) == IF i=0 THEN <<>> ELSE Entry(i)
Commit ==
    /\ Live /\ s.pending /\ N<Total
    /\ \E observed \in {Source,[Source EXCEPT ![2]=18],[Source EXCEPT ![9]="retired"]},
          base \in {N,IF N=0 THEN 0 ELSE N-1},
          last \in {Boundary(N),<<Source,N,"other">>} :
         /\ observed=Source \/ Fault="Source"
         /\ base=N \/ Fault="Late"
         /\ last=Boundary(N) \/ Fault="Boundary"
         /\ Audit([s EXCEPT !.rows=Append(@,Entry(base+1)), !.volume=@+Units(base+1),
                             !.pending=FALSE],
                    observed=Source /\ base=N /\ last=Boundary(N))
\* An earlier callback arrives after a later import. Never count it again.
Delayed ==
    /\ Live /\ s.interrupted>0 /\ ~s.pending /\ N>=s.interrupted /\ ~s.late
    /\ Advance([s EXCEPT !.late=TRUE, !.volume=IF Fault="Double" THEN @+Units(N) ELSE @])

\* This is the trusted external exporter's exact durable save. The catalog
\* itself sees only the authenticated sequence, not a copy of that proof.
Store ==
    /\ Live /\ ~s.pending /\ s.saved=s.ack /\ s.saved<N
    /\ LET next == s.saved+1
       IN \E proof \in {Entry(next),[Entry(next) EXCEPT ![2]=next+1],
                        [Entry(next) EXCEPT ![3]="wrong"]} :
            /\ proof=Entry(next) \/ Fault="WrongReceipt"
            /\ Audit([s EXCEPT !.saved=next],proof=s.rows[next])
Mark ==
    /\ Live /\ ~s.pending
    /\ \E i \in 1..Total :
         /\ (i<=s.saved /\ i<=s.ack+1) \/ Fault="BeforeSave"
         /\ Advance([s EXCEPT !.ack=IF i>s.ack THEN i ELSE s.ack,
                      !.repeated=(@ \/ i<=s.ack),
                      !.private=IF Fault="Private" THEN i ELSE s.private,
                      !.confirmed=IF Fault="Peer" THEN i ELSE s.confirmed,
                      !.reserved=IF Fault="Release" THEN 0 ELSE s.reserved])
\* The public cursor cannot confirm even one private transaction. Only
\* this distinct private operation may advance the customer's receipt.
PrivateReceipt ==
    /\ s.stage="C14" /\ s.private=0
    /\ Advance([s EXCEPT !.private=1])
Refresh ==
    /\ s.stage="C14" /\ s.published=5 /\ ~s.pending
    /\ Advance([s EXCEPT !.published=9])

\* A published ownership snapshot can lag live pool revision 8 (9 after
\* KEEP). Neither an unpublished refresh nor a stale standby is substituted.
View == <<Standby,Source,s.rows,s.ack,s.saved,s.volume,s.published,
          s.available,s.reserved,s.private,s.confirmed,Fills>>
Observe ==
    /\ s.stage \in {"C13","Frozen"}
    /\ \E seen \in {View,[View EXCEPT ![1][1]="other"],[View EXCEPT ![1][2]="V1"],
              [View EXCEPT ![2][2]=18],[View EXCEPT ![2][9]="retired"],
              [View EXCEPT ![3] = << <<Source,1,"wrong">> >>],[View EXCEPT ![4]=s.ack+1],
              [View EXCEPT ![7]=6],[View EXCEPT ![9]=0],
              [View EXCEPT ![12] = <<"B","A","A">>]} :
         LET fresh == seen=View
             capture == s.stage="C13"
             approved == IF capture THEN fresh \/ Fault="Stale"
                         ELSE seen=s.snapshot \/ Fault="Drift"
         IN IF (s.pending /\ Fault # "Busy") \/ ~approved
            THEN Advance([s EXCEPT !.stage="Refused",
                  !.reason=IF s.pending THEN "Busy" ELSE IF capture THEN "Stale" ELSE "Drift"])
            ELSE Audit([s EXCEPT !.stage=IF capture THEN "Frozen" ELSE "C14",
                      !.snapshot=IF capture THEN seen ELSE s.snapshot],
                       fresh /\ ~s.pending)
Next == Poll \/ Lose \/ Commit \/ Delayed \/ Store \/ Mark \/ PrivateReceipt
        \/ Refresh \/ Observe \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
IndependentCatalog ==
    /\ ~s.bad /\ s.ack<=s.saved /\ s.saved<=N /\ N<=Total
    /\ s.rows=Prefix(N) /\ s.volume=Volume(N)
    /\ s.available=400 /\ s.reserved=100 /\ s.confirmed=1
    /\ (s.stage # "C14" => s.private=0 /\ s.published=5)
    /\ (s.stage="Frozen" => ~s.pending /\ s.snapshot=View)
    /\ (s.stage="C14" => s.snapshot[1]=Standby /\ s.snapshot[2]=Source
                        /\ s.snapshot[4]<=s.ack /\ s.snapshot[5]<=s.saved)
NeverPartial == ~(s.stage="Frozen" /\ N=2 /\ s.ack=1 /\ s.saved=2)
NeverLag == ~(s.stage="C14" /\ s.published=5 /\ s.ack=Total /\ s.private=0)
NeverSeparate == ~(s.stage="C14" /\ s.private=1 /\ s.ack=0 /\ N=0)
NeverComplete == ~(s.stage="C14" /\ s.snapshot[4]=1 /\ s.ack=Total /\ s.published=9)
NeverSaved == ~(s.stage="C14" /\ s.snapshot[4]=1 /\ s.snapshot[5]=2 /\ s.ack=Total)
NeverLate == ~(s.late /\ s.stage="C14" /\ N=Total /\ s.ack=Total)
NeverRepeated == ~(s.repeated /\ N=2 /\ s.ack=2 /\ s.private=0)
NeverBusy == ~(s.reason="Busy")
NeverStale == ~(s.reason="Stale" /\ s.ack=2)
NeverDrift == ~(s.reason="Drift" /\ N=3)
=============================================================================
