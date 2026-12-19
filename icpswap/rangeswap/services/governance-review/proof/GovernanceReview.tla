--------------------------- MODULE GovernanceReview ----------------------------
EXTENDS Naturals, ICRules
CONSTANT Bug
VARIABLES operation, role, last, subject, drift, phase, reviewed, change, executable
vars == <<operation, role, last, subject, drift, phase, reviewed, change, executable>>
Pools == {"GrantPool","RevokePool"}
Factory == {"Enroll","Delist"}
Batch == {"GrantInstaller","SetAdmins"}
Rights == {"Registry","Governance"}
Authorized == role = "Governance" \/ (role = "Controller" /\ operation \in Factory)
\* A second target represents the last item in a non-empty bounded batch.
\* A missing or malformed inventory, stale pin or missing subject fails closed.
ValidTarget == last = "Current" \/ (last = "Retired" /\ operation = "GrantPool")
Sound == Authorized /\ ValidTarget /\ subject # "Anonymous" /\ drift = "None"
Same == (operation = "GrantPool" /\ subject \in Rights)
     \/ (operation = "RevokePool" /\ subject = "Other")
Init ==
    /\ operation \in Pools \cup Factory \cup Batch
    /\ role \in {"Governance","Controller","Stranger"}
    /\ last \in IF operation \in Pools THEN {"Current","Retired","Unknown","WrongCode","WrongPair"}
                ELSE {"Current","Unknown","WrongCode","WrongPair","NoInventory"}
    /\ subject \in IF operation \in Factory THEN {"Other"} ELSE Rights \cup {"Other","Anonymous"}
    /\ drift = "None" /\ phase = "Start" /\ reviewed = FALSE /\ executable = FALSE /\ change = "None"
Inspect ==
    /\ phase = "Start"
    /\ phase' = IF (Authorized \/ Bug = "Bypass")
                   /\ (subject # "Anonymous" \/ Bug = "Anonymous")
                   /\ (ValidTarget
                       \/ (Bug = "FirstOnly" /\ last = "Unknown")
                       \/ (Bug = "SkipHash" /\ last = "WrongCode")
                       \/ (Bug = "Extra" /\ last = "WrongPair")
                       \/ (Bug = "NoList" /\ last = "NoInventory")
                       \/ (Bug = "Retired" /\ last = "Retired"))
               THEN "CheckAgain" ELSE "Denied"
    /\ UNCHANGED <<operation,role,last,subject,drift,reviewed,change,executable>>
Observe ==
    /\ phase = "CheckAgain"
    /\ drift' \in {"None","Role","Registry","EarlierTarget","Inventory","Expired"}
    /\ phase' = "End"
    /\ UNCHANGED <<operation,role,last,subject,reviewed,change,executable>>
Finish ==
    /\ phase = "End"
    /\ phase' = "Report"
    /\ reviewed' = (drift = "None" \/ Bug = "IgnoreDrift")
    /\ change' = IF reviewed' THEN IF Same \/ Bug = "Allow" THEN "AlreadySatisfied" ELSE "Blocked" ELSE "None"
    /\ executable' = (reviewed' /\ Bug = "Execute")
    /\ UNCHANGED <<operation,role,last,subject,drift>>
Next == Inspect \/ Observe \/ Finish \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeReview ==
    /\ (phase \in {"CheckAgain","End","Report"} => Authorized /\ ValidTarget /\ subject # "Anonymous")
    /\ reviewed = (phase = "Report" /\ Sound)
    /\ (change = "AlreadySatisfied") = (reviewed /\ Same)
    /\ (change = "Blocked") = (reviewed /\ ~Same)
    /\ ~executable
NeverSatisfied == ~(reviewed /\ Same)
NeverRetired == ~(reviewed /\ operation = "GrantPool" /\ last = "Retired")
NeverRejected == ~(phase = "Denied" /\ operation = "RevokePool" /\ role = "Governance" /\ last = "Retired")
NeverGovernance == ~(reviewed /\ operation = "RevokePool" /\ subject = "Governance" /\ change = "Blocked")
NeverRegistry == ~(reviewed /\ operation = "RevokePool" /\ subject = "Registry" /\ change = "Blocked")
NeverAdd == ~(reviewed /\ role = "Controller" /\ operation = "Enroll")
NeverRemove == ~(reviewed /\ operation = "Delist")
NeverInstall == ~(reviewed /\ operation = "GrantInstaller")
NeverStaff == ~(reviewed /\ operation = "SetAdmins")
NeverDenied == ~(phase = "Denied" /\ last = "Current" /\ operation = "GrantPool" /\ role = "Controller")
NeverStale == ~(phase = "Report" /\ drift = "EarlierTarget" /\ ~reviewed)
NeverExpired == ~(phase = "Report" /\ drift = "Expired" /\ ~reviewed)
===============================================================================
