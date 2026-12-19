------------------------------ MODULE Listing ------------------------------
EXTENDS Naturals, Sequences
CONSTANT Bug
VARIABLES pc, requested, target, owner, cancelled, calls, reply, counts, authority
vars == <<pc,requested,target,owner,cancelled,calls,reply,counts,authority>>
Init ==
  /\ pc="Start" /\ target=1 /\ requested=1 /\ owner=1
  /\ calls=0 /\ cancelled=FALSE /\ reply= <<>>
  /\ counts=FALSE /\ authority=FALSE
Ordered(xs) ==
  /\ Len(xs)<=3
  /\ \A i \in 1..Len(xs): xs[i] \in 1..4
  /\ \A i \in 2..Len(xs): xs[i-1]<xs[i]
Request ==
  /\ pc="Start"
  /\ calls'=IF Bug="Repeat" THEN 2 ELSE 1
  /\ requested'=owner /\ pc'="Wait"
  /\ UNCHANGED <<target,owner,cancelled,reply,counts,authority>>
Receive ==
  /\ pc="Wait"
  /\ reply' \in {<<>>,<<2>>,<<1,3,4>>,<<2,1>>,<<1,1>>,<<1,2,3,4>>}
  /\ owner' \in {1,2} /\ target' \in {1,2} /\ cancelled' \in BOOLEAN
  /\ pc'=IF (Ordered(reply') \/ Bug="Malformed")
           /\ ((owner'=requested /\ target'=1 /\ ~cancelled') \/ Bug="Scope")
         THEN "Publish" ELSE "Discard"
  /\ counts'= (pc'="Publish" /\ Bug="Counts")
  /\ authority'= (pc'="Publish" /\ Bug="Authority")
  /\ UNCHANGED <<calls,requested>>
Next == Request \/ Receive \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SingleRead ==
  /\ (pc#"Start" => calls=1)
  /\ ~authority /\ ~counts
  /\ (pc="Publish" => Ordered(reply) /\ owner=requested /\ target=1 /\ ~cancelled)
NeverFull == ~(pc="Publish" /\ Len(reply)=3)
NeverHidden == ~(pc="Publish" /\ Len(reply)=0)
NeverInvalid == ~(pc="Discard" /\ ~Ordered(reply) /\ owner=1 /\ target=1 /\ ~cancelled)
NeverChanged == ~(pc="Discard" /\ owner=2 /\ Ordered(reply) /\ target=1 /\ ~cancelled)
NeverCancelled == ~(pc="Discard" /\ cancelled /\ Ordered(reply) /\ target=1 /\ owner=1)
=============================================================================
