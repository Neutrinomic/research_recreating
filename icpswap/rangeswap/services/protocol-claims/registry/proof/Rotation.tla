------------------------------ MODULE Rotation ------------------------------
EXTENDS Naturals, Sequences
CONSTANT Fault
VARIABLES branch, depth, defect, pc, drift, pin, revision, writes
v == <<branch, depth, defect, pc, drift, pin, revision, writes>>
\* Independent oldest-eligible prefixes in reverse IC deployment order.
\* Labels 1..20 follow registry DigestRotation.tla. Build 14 has labels 21..25. Build 15 has one reviewed digest, 26.
Paths == << <<20>>, <<16,15>>, <<17,12,9>>, <<18,13,7,6>>, <<19,14,8,5,3>>, <<21,20>> >>
Source == IF defect = "Skip14" THEN 20 ELSE IF defect = "Unreviewed" THEN 99 ELSE Paths[branch][1]
Target == IF defect = "Cross" THEN 20 + (branch % 6) + 1 ELSE 20 + branch
Pairs == {<<20,21>>, <<16,22>>, <<17,23>>, <<18,24>>, <<19,25>>, <<21,26>>}
Anchor(a,b) ==
    CASE <<a,b>> = <<5,8>> -> 3
      [] <<a,b>> = <<7,13>> -> 6
      [] <<a,b>> = <<8,14>> -> 5
      [] <<a,b>> = <<12,17>> -> 9
      [] <<a,b>> = <<13,18>> -> 7
      [] <<a,b>> = <<14,19>> -> 8
      [] <<a,b>> = <<16,22>> -> 15
      [] <<a,b>> = <<17,23>> -> 12
      [] <<a,b>> = <<18,24>> -> 13
      [] <<a,b>> = <<19,25>> -> 14
      [] <<a,b>> = <<21,26>> -> 20
      [] OTHER -> 0
\* The first pre-admission deployment is the last element. For a linked
\* record the first element is the immediate predecessor, not a middle hop.
Correct == SubSeq(Paths[branch],1,depth+1)
Observed == CASE defect \in {"Skip14","Unreviewed"} -> <<Source>>
              [] defect = "Missing" -> SubSeq(Correct,1,depth)
              [] defect = "Anchor" -> [Correct EXCEPT ![depth+1] = 11]
              [] defect = "Swap" -> [Correct EXCEPT ![3] = 5, ![4] = 8]
              [] defect = "Repeat" -> [Correct EXCEPT ![4] = 8]
              [] defect = "Skip" -> <<19,14,5,3>>
              [] defect = "Fifth" -> Append(Correct,11)
              [] OTHER -> Correct
At(i) == IF defect = "Clock" /\ i=4 THEN 47 ELSE 50-i
Version(i) == IF defect = "Version" /\ i=4 THEN 97 ELSE 100-i
Recent(i) == /\ (i # 4 \/ defect # "Controller" \/ Fault = "Controller")
             /\ (i # 4 \/ defect # "Reinstall" \/ Fault = "Reinstall")
             /\ (i # 4 \/ defect # "Issuer" \/ Fault = "Issuer")
             /\ At(i) > 10 /\ (At(i) < At(i-1) \/ Fault = "Clock")
             /\ Version(i) > 1 /\ (Version(i) < Version(i-1) \/ Fault = "Version")
Step(i) == IF i = 1 THEN Observed[i] = Source
           ELSE LET next == IF i = 2 THEN Target ELSE Observed[i-2]
                IN Observed[i] = Anchor(Observed[i-1],next)
History ==
    /\ Len(Observed) = depth + 1
    /\ depth <= (IF Fault = "Cap3" THEN 3 ELSE 4)
    /\ \A i \in 1..depth : Recent(i) /\ Step(i)
    /\ (Fault = "Anchor" \/ Step(depth+1))
    /\ defect # "Latest" /\ defect # "ReinstalledBase"
    /\ defect # "Controllers"
OK == defect \in {"OK","Setup"}
Local == (drift = 0 \/ (Fault = "Stale" /\ pc=5 /\ drift=6))
         /\ (<<Source,Target>> \in Pairs \/ Fault = "Cross"
             \/ (Fault = "Skip14" /\ defect = "Skip14")
             \/ (Fault = "Unreviewed" /\ defect = "Unreviewed"))
Check == CASE pc = 0 -> TRUE
           [] pc = 1 -> defect # "Status"
           [] pc = 2 -> History
           [] pc = 3 -> defect # "Activation" \/ Fault = "Activation"
           [] pc = 4 -> defect # "After" \/ Fault = "After"
           [] OTHER -> TRUE
Issues == {"OK","Setup","Cross","Anchor","Latest","ReinstalledBase","Controllers",
           "Status","Activation","After","Missing"}
          \cup (IF branch=6 /\ depth=0 THEN {"Skip14","Unreviewed"} ELSE {})
          \cup (IF depth=4 THEN {"Controller","Reinstall","Issuer","Clock","Version",
                                 "Swap","Repeat","Skip","Fifth"} ELSE {})
Init ==
    /\ branch \in 1..6 /\ depth \in 0..(Len(Paths[branch])-1)
    /\ defect \in Issues /\ pc = 0 /\ drift = 0
    /\ pin = Source /\ revision = 1 /\ writes = 0
Observe ==
    /\ pc \in 0..4
    /\ pc' = IF Local /\ Check THEN pc+1 ELSE 7
    /\ UNCHANGED <<branch,depth,defect,drift,pin,revision,writes>>
Race ==
    /\ pc \in 0..5 /\ drift=0 /\ drift'=pc+1
    /\ UNCHANGED <<branch,depth,defect,pc,pin,revision,writes>>
Commit ==
    /\ pc = 5
    /\ pc' = IF Local THEN 6 ELSE 7
    /\ pin' = IF Local THEN Target ELSE pin
    /\ writes' = IF Local THEN writes+1 ELSE writes
    /\ revision' = IF Local THEN revision+1 ELSE revision
    /\ UNCHANGED <<branch,depth,defect,drift>>
Repeat ==
    /\ pc = 6 /\ pin # Source /\ revision # 1 /\ pc' = 8
    /\ UNCHANGED <<branch,depth,defect,drift,pin,revision,writes>>
Next == Observe \/ Race \/ Commit \/ Repeat \/ UNCHANGED v
Spec == Init /\ [][Next]_v
GuardedRotation ==
    /\ writes \in 0..1 /\ revision = 1+writes
    /\ (writes = 1) = (pc \in {6,8})
    /\ pin = (IF writes = 1 THEN 20+branch ELSE Source)
    /\ (writes = 1 => OK /\ drift=0 /\ Observed = Correct)
    /\ (pc = 7 => ~OK \/ drift # 0)
NeverDirect == ~(pc = 8 /\ branch=1 /\ depth=0)
NeverLinked == ~(pc = 8 /\ branch=2 /\ depth=1)
NeverTrail == ~(pc = 8 /\ branch=3 /\ depth=2)
NeverSeries == ~(pc = 8 /\ branch=4 /\ depth=3)
NeverFourth == ~(pc = 8 /\ branch=5 /\ depth=4)
NeverLater == ~(pc = 8 /\ branch=5 /\ depth=2 /\ defect = "Setup")
NeverCross == ~(pc = 7 /\ defect = "Cross" /\ drift=0)
NeverMissing == ~(pc = 7 /\ defect = "Missing" /\ depth=4 /\ drift=0)
NeverController == ~(pc = 7 /\ defect = "Controller" /\ drift=0)
NeverStale == ~(pc = 7 /\ drift=6 /\ OK)
Never15Direct == ~(pc = 8 /\ branch=6 /\ depth=0)
Never15Linked == ~(pc = 8 /\ branch=6 /\ depth=1)
NeverSkip14 == ~(pc = 7 /\ defect="Skip14" /\ drift=0)
NeverUnreviewed == ~(pc = 7 /\ defect="Unreviewed" /\ drift=0)
=============================================================================
