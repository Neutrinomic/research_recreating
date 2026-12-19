---- MODULE Images ----
EXTENDS Naturals, FiniteSets
CONSTANT Fault
VARIABLES session, size, owner, matching, sealed, active, retained, approved, cleared,
          breach, result
vars == <<session,size,owner,matching,sealed,active,retained,approved,cleared,breach,result>>
Init == /\ session=0 /\ size=0 /\ owner=0 /\ matching=TRUE /\ sealed=FALSE
        /\ active=0 /\ retained={} /\ approved={} /\ cleared={}
        /\ breach=FALSE /\ result="idle"
Start(u) ==
    /\ size=0 /\ session<2
    /\ session'=session+1 /\ owner'=u /\ size'=1 /\ matching'=TRUE
    /\ result' \in {"began","lost"}
    /\ UNCHANGED <<sealed,active,retained,approved,cleared,breach>>
Append(u, correct) ==
    /\ size=1
    /\ u=owner \/ Fault="Mixed"
    /\ breach' = (breach \/ u # owner)
    /\ size'=2 /\ matching'=correct /\ result' \in {"uploaded","lost"}
    /\ UNCHANGED <<session,owner,sealed,active,retained,approved,cleared>>
Seal ==
    /\ size=2 /\ ~sealed /\ (matching \/ Fault="Hash")
    /\ sealed'=TRUE /\ result' \in {"sealed","lost"}
    /\ UNCHANGED <<session,size,owner,matching,active,retained,approved,cleared,breach>>
Clear(actor,exact) ==
    /\ size>0 /\ (actor=owner \/ actor=3)
    /\ exact \/ Fault="Stale"
    /\ breach'=(breach \/ ~exact)
    /\ cleared'=cleared \cup {session}
    /\ size'=0 /\ owner'=0 /\ matching'=TRUE
    /\ sealed'=(sealed /\ Fault="Cleanup")
    /\ retained'=IF Fault="Erase" THEN {} ELSE retained
    /\ result' \in {"lost", IF sealed THEN "sealedClear" ELSE "partialClear"}
    /\ UNCHANGED <<session,active,approved>>
Activate(actor) ==
    /\ sealed /\ (actor=3 \/ Fault="Auth")
    /\ breach'=(breach \/ actor # 3)
    /\ active'=session /\ approved'=approved \cup {session}
    /\ retained'=retained \cup {session}
    /\ size'=0 /\ owner'=0 /\ sealed'=FALSE /\ result' \in {"approvalLost","activated"}
    /\ UNCHANGED <<session,matching,cleared>>
Refuse ==
    /\ \/ /\ sealed /\ owner \in 1..2 /\ Fault # "Auth"
          /\ result'="wrongRole"
       \/ /\ session=2 /\ size>0 /\ 1 \in cleared /\ Fault # "Stale"
          /\ result'="stale" 
    /\ UNCHANGED <<session,size,owner,matching,sealed,active,retained,approved,cleared,breach>>
Inspect ==
    /\ result="approvalLost" /\ result'="observed"
    /\ UNCHANGED <<session,size,owner,matching,sealed,active,retained,approved,cleared,breach>>
Next ==
    \/ \E u \in 1..2: Start(u) \/ \E c \in BOOLEAN: Append(u,c)
    \/ Seal
    \/ \E u \in 1..3: Activate(u) \/ \E e \in BOOLEAN: Clear(u,e)
    \/ Refuse \/ Inspect
    \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeImages ==
    /\ ~breach
    /\ (sealed => (matching /\ size=2 /\ session \notin cleared))
    /\ (size=0)=(owner=0)
    /\ retained=approved /\ approved \cap cleared={}
    /\ (active=0)=(approved={}) /\ (active>0 => active \in retained)
    /\ \A i \in approved: i <= active
NeverSealed == ~sealed
NeverPartial == result # "partialClear"
NeverRemoved == result # "sealedClear"
NeverRecovered == ~(result="observed" /\ active>0)
NeverRetained == Cardinality(retained)<2
NeverRestarted == ~(active=2 /\ 1 \in cleared)
NeverStale == result # "stale"
NeverRefused == result # "wrongRole"
NeverKept == ~(result="sealedClear" /\ active=1)
====
