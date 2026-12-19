--------------------------- MODULE RightsVoice ---------------------------
EXTENDS Naturals, FiniteSets, ICRules
CONSTANT Fault
VARIABLES sponsor, stage, voted, seats, people, voteOwners, voteSigners, changed
vars == <<sponsor,stage,voted,seats,people,voteOwners,voteSigners,changed>>
Owner == <<1,1,2,2>>
Init == /\ sponsor \in 1..3 /\ stage="Build" /\ voted={}
        /\ seats={} /\ people={} /\ voteOwners={} /\ voteSigners={} /\ changed=FALSE
Revoke == /\ stage="Build" /\ ~changed /\ changed'=TRUE
          /\ UNCHANGED <<sponsor,stage,voted,seats,people,voteOwners,voteSigners>>
Record(i,s,prior) ==
  /\ i \notin voted
  /\ LET owner == Owner[i]
         signer == IF Fault="Auto" /\ stage="Build" /\ changed THEN owner ELSE s
         owners == IF Fault="Reset" THEN {} ELSE voteOwners
         identities == IF Fault="Legacy" /\ prior THEN {} ELSE voteSigners \cup {signer}
     IN /\ voteOwners'=owners \cup {IF Fault="Owner" THEN i ELSE owner}
        /\ voteSigners'=IF Fault="Actor" THEN voteSigners \cup {owner}
                         ELSE IF Fault="Cross" /\ owner \in voteOwners THEN voteSigners ELSE identities
        /\ people'=people \cup {s} /\ seats'=seats \cup {owner}
  /\ voted'=voted \cup {i} /\ stage'="Open" /\ UNCHANGED <<sponsor,changed>>
Publish == /\ stage="Build" /\ Record(1,sponsor,sponsor=1)
Vote == /\ stage="Open" /\ \E i \in 2..4,s \in 1..3: Record(i,s,FALSE)
Next == Revoke \/ Publish \/ Vote \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Pass == Cardinality(voteOwners)>=2 /\ Cardinality(voteSigners)>=2
RightsVoiceSafe == /\ Pass=(Cardinality(seats)>=2 /\ Cardinality(people)>=2)
                   /\ voteOwners=seats /\ voteSigners=people
NeverSingle == ~(Cardinality(seats)=2 /\ Cardinality(people)=1 /\ ~Pass)
NeverSiblings == ~(Cardinality(people)=2 /\ Cardinality(seats)=1 /\ ~Pass)
NeverCross == ~(Cardinality(voted)=3 /\ Pass /\ changed)
NeverLate == ~(sponsor=3 /\ changed /\ Pass)
NeverLegacy == ~(sponsor=1 /\ ~changed /\ Pass)
=============================================================================
