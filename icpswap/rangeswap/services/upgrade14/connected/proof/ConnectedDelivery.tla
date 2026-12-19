-------------------------- MODULE ConnectedDelivery --------------------------
EXTENDS Naturals, Sequences
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* Sequence, not value, identifies a fill. A and B denote distinct valid
\* records. The peer was configured once by consent in a separate C13 pool.
Log == <<"A","A","B">>
Total == Len(Log)
Prefix(n) == SubSeq(Log,1,n)
Identity == <<"V5","pool",17,"peer","C13","producer","consumer">>
Init ==
    s = [build |-> "C13", phase |-> "Idle", confirmed |-> 0, pending |-> 0,
         rows |-> <<>>, replay |-> FALSE, overlap |-> FALSE, interrupted |-> FALSE, receipt |-> FALSE,
         frozen |-> <<>>, stopped |-> "", bad |-> FALSE]
Live == s.build \in {"C13","C14"}
Count == Len(s.rows)
First == s.confirmed+1
Out == IF s.phase="Sending" THEN 1 ELSE 0
Incoming == IF s.phase="Inbox" THEN 1 ELSE 0
Idle == Out=0 /\ Incoming=0 /\ s.pending=0 /\ s.phase="Idle"
Step(r) == s'=r
Audit(r,ok) == Step([r EXCEPT !.bad=(@ \/ ~ok)])

\* A signing client can lose its response after the producer enqueues a
\* request. No implicit push follows a KEEP. Only one address can be live.
Push ==
    /\ Live /\ s.pending=0 /\ First<=Total
    /\ \E width \in {1,2} :
         /\ s.confirmed+width<=Total
         /\ Step([s EXCEPT !.phase="Sending", !.pending=s.confirmed+width])
TransportAck ==
    /\ Live /\ s.phase="Sending"
    /\ Step([s EXCEPT !.phase="Inbox",
              !.confirmed=IF Fault="TransportAck" THEN s.pending ELSE s.confirmed])
\* Reactor authenticates the peer, issuer, caller, maintenance priority
\* and request canister. The operation binds first sequence and width.
Trusted == <<"pool","pool","pool","Maintenance","pool",First,s.pending>>
Notice ==
    /\ Live /\ s.phase="Inbox"
    /\ \E context \in {Trusted, [Trusted EXCEPT ![1]="stranger"],
                       [Trusted EXCEPT ![2]="stranger"], [Trusted EXCEPT ![3]="stranger"],
                       [Trusted EXCEPT ![4]="Control"], [Trusted EXCEPT ![5]="stranger"],
                       [Trusted EXCEPT ![6]=First+1], [Trusted EXCEPT ![7]=s.pending+1]} :
         /\ context=Trusted \/ Fault="Origin"
         /\ LET last == IF Count>s.pending THEN Count ELSE s.pending
                start == IF Fault="Duplicate" THEN First ELSE Count+1
                append == s.rows \o SubSeq(Log,start,last)
            IN Audit([s EXCEPT !.rows=append, !.phase="Reply", !.replay=(@ \/ First<=Count),
                              !.overlap=(@ \/ (First<=Count /\ Count<s.pending))],
                     context=Trusted /\ First<=Count+1 /\ append=Prefix(last))
\* An incoming gap or an overlap conflicting with an already committed
\* sequence receives no business receipt. Its refusal is a stuttering step.
InvalidNotice ==
    /\ Live /\ s.phase="Inbox"
    /\ \E i \in 1..Total :
         /\ i=Count+2 \/ (i=First /\ First<=Count)
         /\ LET value == IF i>Count THEN Log[i] ELSE "conflict"
                accept == IF i>Count THEN i=Count+1 \/ Fault="Gap"
                          ELSE s.rows[i]=value \/ Fault="Conflict"
            IN /\ accept
               /\ Audit([s EXCEPT !.phase="Reply",
                        !.rows=IF i>Count THEN Append(@,value) ELSE @],
                        i<=Count+1 /\ (i>Count \/ value=s.rows[i]))
\* An unrelated result cannot consume the live address. A malformed
\* result on the actual address clears it without advancing confirmation.
Expected == <<"peer","address",First,s.pending,SubSeq(Log,First,s.pending)>>
Settle ==
    /\ Live /\ s.phase="Reply"
    /\ \E r \in {Expected,[Expected EXCEPT ![1]="other"],[Expected EXCEPT ![2]="old"],
                 [Expected EXCEPT ![3]=First+1],[Expected EXCEPT ![4]=s.pending+1],
                 [Expected EXCEPT ![5] = <<"wrong">>]} :
         /\ (r[1]="peer" /\ r[2]="address") \/ Fault="Address"
         /\ LET confirmed == r=Expected \/ Fault="Address"
                             \/ (Fault="Sequence" /\ r[5]=Expected[5])
                             \/ (Fault="Payload" /\ r[3]=First /\ r[4]=s.pending)
            IN Audit([s EXCEPT !.confirmed=IF confirmed THEN s.pending ELSE s.confirmed,
                      !.pending=0, !.phase="Idle", !.receipt=(@ \/ ~confirmed)],
                     confirmed=(r=Expected))

\* Check the exact archived prefix and suffix, origin and peer on both
\* sides of the maintenance window. A read can be lost before verification.
Image == <<Identity,Log,s.confirmed,s.rows>>
Ready ==
    /\ Idle \/ (Fault="OutgoingOnly" /\ Out=0)
    /\ Count=s.confirmed \/ Fault="Prefix"
    /\ s.rows=Prefix(Count)
Capture ==
    /\ s.build="C13"
    /\ \E observed \in {Image,[Image EXCEPT ![1][4]="newPeer"],
                        [Image EXCEPT ![4] = <<"wrong">>]} :
         IF Ready /\ (observed=Image \/ Fault="WrongPeer")
         THEN Audit([s EXCEPT !.build="Frozen", !.frozen=observed],
                    Idle /\ Count=s.confirmed /\ observed=Image)
         ELSE Step([s EXCEPT !.build="Rejected", !.stopped=IF Ready THEN "Peer" ELSE s.phase])
Interrupt ==
    /\ s.build="Frozen" /\ ~s.interrupted
    /\ Step([s EXCEPT !.interrupted=TRUE])
Verify ==
    /\ s.build="Frozen"
    /\ \E observed \in {Image, [Image EXCEPT ![1][3]=18], [Image EXCEPT ![1][4]="newPeer"],
           [Image EXCEPT ![1][5]="C14"], [Image EXCEPT ![2] = <<"B","A","A">>],
           [Image EXCEPT ![3]=s.confirmed+1], [Image EXCEPT ![4] = <<"wrong">>]} :
         IF observed=s.frozen \/ Fault="Drift"
         THEN Audit([s EXCEPT !.build="C14"],observed=Image)
         ELSE Step([s EXCEPT !.build="Rejected", !.stopped="Drift"])
Next == Push \/ TransportAck \/ Notice \/ InvalidNotice \/ Settle
        \/ Capture \/ Interrupt \/ Verify \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
ContiguousDelivery ==
    /\ ~s.bad /\ s.confirmed<=Count /\ Count<=Total
    /\ s.rows=Prefix(Count)
    /\ ((s.pending=0) = (s.phase="Idle"))
    /\ (s.pending>0 => s.confirmed<s.pending /\ s.pending<=Total)
    /\ (s.build="Frozen" => Idle /\ s.confirmed=Count /\ Image=s.frozen)
    /\ (s.build="C14" => s.frozen[1]=Identity /\ s.frozen[3]<=s.confirmed)
NeverTransport == ~(s.phase="Inbox" /\ Out=0 /\ Incoming=1 /\ s.pending>0 /\ Count=0)
NeverBusy == ~(s.stopped="Inbox" /\ Out=0 /\ s.pending>0)
NeverMismatch == ~(s.stopped="Peer" /\ s.confirmed=2)
NeverUnconfirmed == ~(s.stopped="Idle" /\ Count>s.confirmed)
NeverSuffix == ~(s.build="C14" /\ s.confirmed=1 /\ Count=1 /\ Idle)
NeverDuplicate == ~(s.build="C14" /\ s.confirmed=Total /\ s.replay /\ s.receipt)
NeverEqual == ~(s.confirmed=2 /\ s.rows = <<"A","A">>)
NeverRecovered == ~(s.interrupted /\ s.build="C14" /\ s.frozen[3]=1 /\ s.confirmed=Total)
NeverDrift == ~(s.stopped="Drift" /\ Count=2)
NeverOverlapping == ~(s.overlap /\ s.phase="Reply" /\ s.confirmed=0 /\ s.pending=2 /\ Count=2)
=============================================================================
