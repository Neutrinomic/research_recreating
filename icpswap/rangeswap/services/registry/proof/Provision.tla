--------------------------- MODULE Provision ----------------------------
EXTENDS Naturals, ICRules
CONSTANT RetryUnknown
VARIABLES phase, approved, authority, controllers, uploaded, creates, installs,
          paid, installed, pinned, admitted
vars == <<phase, approved, authority, controllers, uploaded, creates, installs,
          paid, installed, pinned, admitted>>
Init ==
    /\ phase = "Idle" /\ approved = TRUE /\ authority = TRUE /\ controllers = TRUE
    /\ uploaded = 0 /\ creates = 0 /\ installs = 0 /\ paid = 0
    /\ installed = FALSE /\ pinned = FALSE /\ admitted = FALSE

\* At most one live generation of an approved release. Two ordered chunks.
\* A reply can be lost after the peer commits. Unchanged peer settings
\* during a single status-check/commit interval are a governance assumption.
Begin ==
    /\ (phase = "Idle" \/ (RetryUnknown = "create" /\ phase = "CreateSent" /\ creates < 2))
    /\ approved /\ authority
    /\ \E ok \in BOOLEAN :
        /\ phase' = IF ok THEN "CreateSent" ELSE phase
        /\ creates' = IF Dispatched(TRUE,0,ok,TRUE) THEN creates + 1 ELSE creates
    /\ UNCHANGED <<approved,authority,controllers,uploaded,installs,paid,installed,pinned,admitted>>
Allocate ==
    /\ phase = "CreateSent" /\ paid < creates
    /\ paid' = paid + 1 /\ phase' \in {"Uploading", "CreateSent"}
    /\ UNCHANGED <<approved,authority,controllers,uploaded,creates,installs,installed,pinned,admitted>>
Chunk ==
    /\ phase = "Uploading" /\ uploaded < 2 /\ approved /\ authority
    /\ phase' = "ChunkSent"
    /\ UNCHANGED <<approved,authority,controllers,uploaded,creates,installs,paid,installed,pinned,admitted>>
Receipt ==
    /\ phase = "ChunkSent" /\ uploaded < 2
    /\ uploaded' = uploaded + 1 /\ phase' = "Uploading"
    /\ UNCHANGED <<approved,authority,controllers,creates,installs,paid,installed,pinned,admitted>>
Install ==
    /\ (phase = "Uploading" \/ (RetryUnknown = "install" /\ phase = "InstallSent" /\ installs < 2))
    /\ uploaded = 2 /\ approved /\ authority /\ controllers
    /\ phase' = "InstallSent" /\ installs' = installs + 1
    /\ UNCHANGED <<approved,authority,controllers,uploaded,creates,paid,installed,pinned,admitted>>
Effect ==
    /\ phase = "InstallSent" /\ ~installed /\ installed' = TRUE
    /\ UNCHANGED <<phase,approved,authority,controllers,uploaded,creates,installs,paid,pinned,admitted>>
Verify ==
    /\ phase = "InstallSent" /\ installed /\ controllers /\ approved /\ authority
    /\ phase' = "Pinned" /\ pinned' = TRUE
    /\ UNCHANGED <<approved,authority,controllers,uploaded,creates,installs,paid,installed,admitted>>
Publish ==
    /\ phase = "Pinned" /\ approved /\ authority /\ controllers
    /\ admitted' = TRUE /\ phase' = "Ready"
    /\ UNCHANGED <<approved,authority,controllers,uploaded,creates,installs,paid,installed,pinned>>
Drift ==
    /\ phase # "Ready"
    /\ approved' \in BOOLEAN /\ authority' \in BOOLEAN /\ controllers' \in BOOLEAN
    /\ UNCHANGED <<phase,uploaded,creates,installs,paid,installed,pinned,admitted>>

Next == Begin \/ Allocate \/ Chunk \/ Receipt \/ Install \/ Effect \/ Verify \/ Publish \/ Drift \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeProvision ==
    /\ creates <= 1 /\ installs <= 1 /\ paid <= creates
    /\ (installs = 1 => paid = 1 /\ uploaded = 2)
    /\ (admitted => controllers /\ authority /\ approved /\ pinned /\ installed /\ phase = "Ready")
NeverUncertainCreation == ~(phase = "CreateSent" /\ paid = 1)
NeverUncertainInstall == ~(phase = "InstallSent" /\ installed)
NeverRevoked == ~(phase = "InstallSent" /\ installed /\ ~authority)
NeverQueued == ~admitted
===========================================================================
