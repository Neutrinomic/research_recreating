------------------------------ MODULE Roster ------------------------------
EXTENDS Naturals, Sequences, FiniteSets
CONSTANT Fault
VARIABLES scenario, field, pc, phase, after, seen, mark, revision, probes,
          checked, tags, eligible, plan, writes
vars == <<scenario,field,pc,phase,after,seen,mark,revision,probes,
          checked,tags,eligible,plan,writes>>
\* A row is <<pool,creation,phase,pair>>. 10 replaces 13 on the same pair.
\* Six entries and two per page abstract the 128 and 32 limits.
Rows == << <<10,30,3,1>>, <<11,40,3,2>>, <<12,20,4,3>>,
           <<13,10,5,1>>, <<14,50,5,4>>, <<15,60,5,5>> >>
Width == 2
Cap == 6
BadPage == {"SamePool","SameCreation","Reverse","WrongPhase","Oversized","Backwards","Overflow"}
Bad == BadPage \cup {"Drift","LateDrift","Conflict","Unavailable","Registry"}
Cases == Bad \cup {"Steady","Empty","WrongApproval","WrongHash","MissingRetired"}
Expected == IF scenario="Empty" THEN <<>> ELSE Rows
Fields(r) == <<r[1],777,r[2],100+r[1],200+r[4],300+r[4],3000,60>>
\* Keep the trusted registry principal distinct from the per-pool digest.
Digest(r) == 400+r[1]
Enrolled(r) == r[1] \notin {11,12} /\ ~(scenario="MissingRetired" /\ r[1]=14)
Display(r) == IF r[1]=13 /\ scenario="Conflict"
              THEN [Fields(r) EXCEPT ![field]=999] ELSE Fields(r)
Approval(r) == IF r[1]=10 /\ scenario="WrongApproval"
               THEN [Fields(r) EXCEPT ![field]=999] ELSE Fields(r)
ApprovedHash(r) == IF r[1]=10 /\ scenario="WrongHash" THEN 0 ELSE Digest(r)
\* Retired predecessor 13 still has a pre-retirement catalog display.
DisplayedRetired(r) == r[3]=5 /\ r[1]#13
Matches(r) == (Display(r)=Fields(r) \/ Fault="Conflict")
              /\ (Fault#"StaleDisplay" \/ DisplayedRetired(r)=(r[3]=5))
\* The controller has also reviewed 11 and 12, neither enrolled in the catalog.
Allow(r) == /\ (r[1] \in {10,11,12,13} \/ Fault="Unapproved")
            /\ (Approval(r)=Fields(r) \/ Fault="Approval")
            /\ (ApprovedHash(r)=Digest(r) \/ Fault="Hash")
Category(r) == IF Enrolled(r) THEN "enrolled"
               ELSE IF r[3]=3 \/ Fault="Historical" THEN "review" ELSE "recover"
Window == SelectSeq(Expected,LAMBDA r : r[3]=phase /\ r[2]>after)
Normal == SubSeq(Window,1,IF Len(Window)>Width THEN Width ELSE Len(Window))
Page == CASE scenario="SamePool" /\ phase=4 -> << <<10,20,4,3>> >>
          [] scenario="SameCreation" /\ phase=4 -> << <<12,30,4,3>> >>
          [] scenario="Reverse" /\ phase=3 -> <<Rows[2],Rows[1]>>
          [] scenario="WrongPhase" /\ phase=4 -> << <<12,20,3,3>> >>
          [] scenario="Oversized" /\ phase=3 -> <<Rows[1],Rows[2],<<90,70,3,6>>>>
          [] scenario="Backwards" /\ phase=5 /\ after=50 -> << <<15,45,5,5>> >>
          [] scenario="Overflow" /\ phase=5 /\ after=50 -> <<Rows[6],<<16,70,5,6>>>>
          [] OTHER -> Normal
Joined == seen \o Page
Unique(col) == Cardinality({Joined[i][col] : i \in DOMAIN Joined})=Len(Joined)
Sane == /\ Len(Page)<=Width /\ (Len(Joined)<=Cap \/ Fault="Cap")
        /\ (Unique(1) \/ Fault="Pool") /\ (Unique(2) \/ Fault="Creation")
        /\ \A i \in DOMAIN Page :
              /\ Page[i][3]=phase
              /\ (Fault="Order" \/ Page[i][2]>(IF i=1 THEN after ELSE Page[i-1][2]))
Ready == scenario \notin Bad
Wanted == CASE scenario="Empty" -> {}
            [] scenario \in {"WrongApproval","WrongHash"} -> {13}
            [] OTHER -> {10,13}
Init ==
    /\ scenario \in Cases /\ revision=100
    /\ field \in (IF scenario \in {"Conflict","WrongApproval"} THEN 1..8 ELSE {1})
    /\ pc="start" /\ phase=3 /\ after=0 /\ seen= <<>> /\ mark=0 /\ probes={}
    /\ checked=0 /\ tags= <<>> /\ eligible={} /\ plan={} /\ writes=0
Start ==
    /\ pc="start" /\ mark'=revision
    /\ pc'=IF scenario="Registry" /\ Fault#"Registry" THEN "restart" ELSE "scan"
    /\ UNCHANGED <<scenario,field,phase,after,seen,revision,probes,checked,tags,eligible,plan,writes>>
Fetch ==
    /\ pc="scan"
    /\ revision'=IF scenario="Drift" /\ phase=4 THEN revision+1 ELSE revision
    /\ LET full == Len(Page)=Width /\ Fault#"Probe"
           valid == Sane
       IN /\ pc'=IF ~valid THEN "restart" ELSE IF ~full /\ phase=5 THEN "lookup" ELSE "scan"
          /\ seen'=IF valid THEN Joined ELSE seen
          /\ after'=IF valid /\ full THEN Page[Width][2] ELSE 0
          /\ phase'=IF valid /\ ~full THEN phase+1 ELSE phase
          /\ probes'=IF Page= <<>> /\ after>0 THEN probes \cup {phase} ELSE probes
    /\ UNCHANGED <<scenario,field,mark,checked,tags,eligible,plan,writes>>
Lookup ==
    /\ pc="lookup" /\ checked<Len(seen)
    /\ revision'=IF scenario="LateDrift" /\ checked=5 THEN revision+1 ELSE revision
    /\ LET r == seen[checked+1]
           ok == scenario#"Unavailable" /\ (~Enrolled(r) \/ Matches(r))
           take == (Enrolled(r) \/ Fault="Absent") /\ Allow(r) /\ ~(Fault="Pair" /\ r[1]=13)
       IN /\ checked'=checked+1 /\ pc'=IF ok THEN "lookup" ELSE "restart"
          /\ tags'=Append(tags,Category(r))
          /\ eligible'=IF ok /\ take THEN eligible \cup {r[1]} ELSE eligible
          /\ writes'=IF Fault="Enroll" /\ ~Enrolled(r) THEN 1 ELSE writes
    /\ UNCHANGED <<scenario,field,phase,after,seen,mark,probes,plan>>
Finish ==
    /\ pc="lookup" /\ checked=Len(seen)
    /\ LET accept == revision=mark \/ Fault="Drift"
       IN /\ plan'=IF accept THEN eligible ELSE {}
          /\ pc'=IF accept THEN "ready" ELSE "restart"
    /\ UNCHANGED <<scenario,field,phase,after,seen,mark,revision,probes,checked,tags,eligible,writes>>
Next == Start \/ Fetch \/ Lookup \/ Finish \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
RosterSafe ==
    /\ writes=0
    /\ (pc#"ready" => plan={})
    /\ (pc="restart" => ~Ready)
    /\ (pc="ready" =>
        /\ Ready /\ seen=Expected /\ checked=Len(Expected) /\ plan=Wanted
        /\ IF scenario="Empty" THEN tags= <<>>
           ELSE /\ 3 \in probes
                /\ tags= <<"enrolled","review","recover","enrolled",
                     IF scenario="MissingRetired" THEN "recover" ELSE "enrolled","enrolled">>)
NeverBoth == ~(pc="ready" /\ scenario="Steady" /\ plan={10,13})
NeverProbe == ~(pc="ready" /\ 3 \in probes)
NeverEmpty == ~(pc="ready" /\ scenario="Empty")
NeverHistorical == ~(pc="ready" /\ scenario="Steady" /\ tags[3]="recover" /\ tags[2]="review")
NeverConflict == ~(pc="restart" /\ scenario="Conflict" /\ field=8 /\ checked=4)
NeverStale == ~(pc="restart" /\ scenario="LateDrift" /\ checked=6)
NeverOverflow == ~(pc="restart" /\ scenario="Overflow" /\ Len(seen)=5)
NeverHash == ~(pc="ready" /\ scenario="WrongHash" /\ plan={13})
NeverIdentity == ~(pc="ready" /\ scenario="WrongApproval" /\ field=4 /\ plan={13})
NeverRetired == ~(pc="ready" /\ scenario="MissingRetired" /\ tags[5]="recover")
=============================================================================
