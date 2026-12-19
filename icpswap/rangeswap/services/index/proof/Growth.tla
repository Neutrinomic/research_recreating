----------------------------- MODULE Growth -----------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT SkipRecheck
VARIABLES count, ticket, refusal, retry, saved
vars == <<count, ticket, refusal, retry, saved>>
Pools == {1,2}
Prefix == 1
Shared == 2
Extra(x) == IF x>Prefix THEN x-Prefix ELSE 0
Reserve(x) == IF x<Prefix THEN Prefix-x ELSE 0
Used == Extra(count[1])+Extra(count[2])
Room(p) == IF Used <= Shared THEN Reserve(count[p])+Shared-Used ELSE 0
Init ==
    /\ count=[p \in Pools |-> 0] /\ ticket=count /\ saved=count
    /\ refusal=FALSE /\ retry=FALSE
Begin(p) ==
    /\ ticket[p]=0
    /\ \E n \in 1..2: n<=Room(p) /\ ticket'=[ticket EXCEPT ![p]=n]
    /\ UNCHANGED <<count,saved,refusal,retry>>
Commit(p) ==
    /\ ticket[p]>0
    /\ LET fits == ticket[p]<=Room(p)
           target == [count EXCEPT ![p]=@+ticket[p]]
       IN /\ count'=IC!Commit(count,target,TRUE,SkipRecheck \/ fits)
          /\ refusal'=(refusal \/ ~fits)
          /\ retry'=(retry \/ (refusal /\ fits /\ ticket[p]=1))
    /\ ticket'=[ticket EXCEPT ![p]=0]
    /\ UNCHANGED saved
Mark(p) ==
    /\ saved[p]<count[p]
    /\ saved'=[saved EXCEPT ![p]=@+1]
    /\ UNCHANGED <<count,ticket,refusal,retry>>
Next == \E p \in Pools: Begin(p) \/ Commit(p) \/ Mark(p)
Spec == Init /\ [][Next \/ UNCHANGED vars]_vars
Growth ==
    /\ Used<=Shared
    /\ \A p \in Pools: saved[p]<=count[p] /\ count[p]<=Prefix+Shared
NeverBusy == count[1]#Prefix+Shared
NeverSplit == ~(count[1]=2 /\ count[2]=2)
NeverContended == ~refusal
NeverShortRetry == ~(retry /\ Used=Shared)
NeverProtected == ~(count[1]=3 /\ count[2]=0 /\ ticket[2]=1)
NeverSaved == ~(count[1]=3 /\ saved[1]=3 /\ count[2]=1)
=========================================================================
