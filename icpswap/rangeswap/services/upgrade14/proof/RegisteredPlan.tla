--------------------------- MODULE RegisteredPlan ---------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES pc, edge, version, drift, committed
vars == <<pc, edge, version, drift, committed>>
\* The five image labels are those of verification/rotation14/proof/Rotation.tla.
\* The same digest for candidate14 and upgrade1314 cannot replace manifest checks.
Source == <<20, 16, 17, 18, 19>>[edge]
Target == 20 + edge
From == IF version = 13 THEN Source ELSE IF version = 14 THEN Target ELSE 99
Approved ==
    [ registry |-> "V5", registryCode |-> "V5hash", governance |-> "G",
      caller |-> "G", controllers |-> {"V5","G"}, pool |-> "P", creation |-> 10,
      batch |-> "B", task |-> "B/P", orderedTargets |-> <<"P","Q">>,
      release |-> Target, manifest |-> <<"Keep",Source,Target>>,
      source |-> From, version |-> version, destination |-> 14, enabled |-> TRUE,
      profile |-> <<"P",10,From,80>>, revision |-> 21, active |-> TRUE,
      unresolved |-> FALSE, membership |-> TRUE, room |-> TRUE ]
Different ==
    [ registry |-> "R", registryCode |-> "V4hash", governance |-> "H",
      caller |-> "H", controllers |-> {"V5","G","H"}, pool |-> "Q", creation |-> 11,
      batch |-> "A", task |-> "B/Q", orderedTargets |-> <<"Q","P">>,
      release |-> 21 + (edge % 5), manifest |-> <<"Fresh",0,Target>>,
      source |-> 1, version |-> 12, destination |-> 15, enabled |-> FALSE,
      profile |-> <<"P",10,From,81>>, revision |-> 22, active |-> FALSE,
      unresolved |-> TRUE, membership |-> FALSE, room |-> FALSE ]
Fields == DOMAIN Approved
Live == [f \in Fields |-> IF drift=f THEN Different[f] ELSE Approved[f]]
\* room is the mode budget needed only if a fence could be taken.
\* Admission and a final check are both required. A contract field may drift
\* once, including while a caller is awaiting the registry profile.
Matches == \A f \in Fields : f = Fault \/ Live[f] = Approved[f]
Init ==
    /\ edge \in 1..5 /\ version \in {13,14,15}
    /\ pc = "Review" /\ drift = "" /\ committed = FALSE
Race ==
    /\ pc \in {"Review","Admitted","Start"} /\ drift = ""
    /\ drift' \in (IF version=13 THEN Fields ELSE Fields \ {"room"})
    /\ UNCHANGED <<pc,edge,version,committed>>
Inspect ==
    /\ pc \in {"Review","Admitted"}
    /\ pc' = IF ~Matches THEN "Refused"
             ELSE IF pc="Review" THEN "Admitted" ELSE "Start"
    /\ committed' = (committed \/ Matches)
    /\ UNCHANGED <<edge,version,drift>>
Act ==
    /\ pc = "Start"
    /\ pc' = IF ~Matches /\ Fault # "Stale" THEN "Refused"
             ELSE IF version > 13 /\ Fault # "Reinstall" THEN "Skipped"
             ELSE "Fence"
    /\ UNCHANGED <<edge,version,drift,committed>>
Next == Race \/ Inspect \/ Act \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
PlanBound ==
    /\ DOMAIN Different = Fields
    /\ (pc \in {"Fence","Skipped"} => committed /\ drift = "")
    /\ (pc = "Fence" => version = 13 /\ From = Source)
    /\ (pc = "Skipped" => version >= 14)
    /\ (pc = "Refused" => drift # "")
    /\ (pc = "Admitted" => committed)
NeverFresh  == ~(pc = "Fence" /\ edge = 1)
NeverLinked == ~(pc = "Fence" /\ edge = 2)
NeverTrail  == ~(pc = "Fence" /\ edge = 3)
NeverSeries == ~(pc = "Fence" /\ edge = 4)
NeverChain  == ~(pc = "Fence" /\ edge = 5)
NeverEqual  == ~(pc = "Skipped" /\ version = 14)
NeverNewer  == ~(pc = "Skipped" /\ version = 15)
NeverBusy   == ~(pc = "Refused" /\ ~committed /\ drift = "unresolved")
NeverStale  == ~(pc = "Refused" /\ committed /\ drift = "revision")
NeverCross  == ~(pc = "Refused" /\ committed /\ drift = "release")
NeverBudget == ~(pc = "Refused" /\ drift = "room")
=============================================================================
