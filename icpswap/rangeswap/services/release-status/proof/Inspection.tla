------------------------------ MODULE Inspection ------------------------------
EXTENDS Naturals
CONSTANT Bug
VARIABLES role, phase, sample, view, copy
vars == <<role, phase, sample, view, copy>>
Roles == {"Installer","Validator","BatchAdmin","Outsider"}
Phases == {"Partial","Staged","Pending","Installed","Active"}
Inputs == {"Current","Stale","WrongTarget","WrongImage","WrongOrder","Changed"}
Init ==
    /\ role \in Roles /\ phase \in Phases /\ sample \in Inputs
    /\ view = "Idle" /\ copy = "None"
Visible == role \in {"Installer","Validator"} /\ sample = "Current"
MayCopy == Visible /\ role = "Installer" /\ phase \in {"Staged","Active","Installed"}
Read ==
    LET permit == (role \in {"Installer","Validator"} \/ Bug = "SkipRole")
                   /\ (sample = "Current" \/ (Bug = "UseStale" /\ sample = "Stale")
                       \/ (Bug = "IgnoreOrder" /\ sample = "WrongOrder"))
        certain == phase \in {"Staged","Active","Installed"} \/
                      (Bug = "TrustPending" /\ phase = "Pending")
    IN /\ view' = IF permit THEN phase ELSE "Unknown"
       /\ copy' = IF permit /\ certain /\ (role = "Installer" \/ Bug = "LeakBytes")
                  THEN IF phase = "Staged" THEN "Reviewed" ELSE "Matched"
                  ELSE "None"
       /\ UNCHANGED <<role, phase, sample>>
Spec == Init /\ [][Read]_vars
SafeInspection ==
    \/ (view = "Idle" /\ copy = "None")
    \/ /\ view = IF Visible THEN phase ELSE "Unknown"
       /\ (copy # "None") = MayCopy
       /\ (copy = "Matched") => phase \in {"Installed","Active"}
NeverStaged == ~(view = "Staged" /\ copy = "Reviewed")
NeverPending == ~(view = "Pending" /\ role = "Installer")
NeverValidator == ~(view = "Installed" /\ role = "Validator")
NeverDenied == ~(view = "Unknown" /\ sample = "Current" /\ role = "BatchAdmin")
NeverActive == ~(view = "Active" /\ copy = "Matched")
==============================================================================
