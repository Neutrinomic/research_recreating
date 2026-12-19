------------------------------- MODULE Batch -------------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES phase, image, mode, verified, attempts, installs, grant, package,
          ownership, badAuthority, retryFrom, receipt
v == <<phase,image,mode,verified,attempts,installs,grant,package,
       ownership,badAuthority,retryFrom,receipt>>
Init ==
    /\ phase = "Admitted" /\ image = 1 /\ mode = "Normal"
    /\ verified = FALSE /\ attempts = 0 /\ installs = 0
    /\ grant = TRUE /\ package = TRUE /\ ownership = TRUE /\ badAuthority = FALSE
    /\ retryFrom = "" /\ receipt = "Original"
Allowed == grant /\ package /\ ownership
Policy ==
    /\ phase # "Done"
    /\ \/ /\ grant' = ~grant /\ UNCHANGED <<package,ownership>>
       \/ /\ package' = ~package /\ UNCHANGED <<grant,ownership>>
       \/ /\ ownership' = ~ownership /\ UNCHANGED <<grant,package>>
    /\ UNCHANGED <<phase,image,mode,verified,attempts,installs,badAuthority,retryFrom,receipt>>
Start ==
    /\ phase \in {"Admitted","Failed"} /\ Allowed /\ attempts < 2
    /\ phase' = (IF phase = "Admitted" THEN "Fence" ELSE retryFrom)
    /\ attempts' = attempts + 1
    /\ UNCHANGED <<image,mode,verified,installs,grant,package,ownership,badAuthority,retryFrom,receipt>>
Fence ==
    /\ phase = "Fence" /\ Allowed /\ mode' = "Paused" /\ phase' = "Backup"
    /\ UNCHANGED <<image,verified,attempts,installs,grant,package,ownership,badAuthority,retryFrom,receipt>>
Snapshot ==
    /\ phase = "Backup" /\ Allowed /\ receipt' = "Frozen"
    /\ phase' = "Stopped"
    /\ UNCHANGED <<image,mode,verified,attempts,installs,grant,package,ownership,badAuthority,retryFrom>>
Commit ==
    /\ phase = "Stopped" /\ (Allowed \/ Fault = "SkipCheck")
    /\ image = 1 /\ image' = 2 /\ installs' = installs + 1
    /\ badAuthority' = ~Allowed /\ phase' \in {"Verify","Unknown"}
    /\ UNCHANGED <<mode,verified,attempts,grant,package,ownership,retryFrom,receipt>>
UncertainDelivery ==
    /\ phase = "Stopped" /\ Allowed /\ phase' = "Unknown"
    /\ UNCHANGED <<image,mode,verified,attempts,installs,grant,package,ownership,badAuthority,retryFrom,receipt>>
Resolve ==
    /\ phase = "Unknown" /\ image = 2 /\ Allowed /\ phase' = "Verify"
    /\ UNCHANGED <<image,mode,verified,attempts,installs,grant,package,ownership,badAuthority,retryFrom,receipt>>
Check ==
    /\ phase = "Verify" /\ Allowed /\ verified' = TRUE /\ phase' = "Resume"
    /\ UNCHANGED <<image,mode,attempts,installs,grant,package,ownership,badAuthority,retryFrom,receipt>>
Open ==
    /\ (phase = "Resume" \/ (Fault = "IgnoreMismatch" /\ phase = "Verify"))
    /\ Allowed /\ phase' = "Done" /\ mode' = "Normal"
    /\ UNCHANGED <<image,verified,attempts,installs,grant,package,ownership,badAuthority,retryFrom,receipt>>
Fail ==
    /\ phase \in {"Fence","Backup","Stopped","Verify","Resume"}
    /\ retryFrom' = phase /\ phase' = "Failed"
    /\ UNCHANGED <<image,mode,verified,attempts,installs,grant,package,ownership,badAuthority,receipt>>
Next == Policy \/ Start \/ Fence \/ Snapshot \/ Commit \/ UncertainDelivery \/ Resolve \/ Check \/ Open \/ Fail \/ UNCHANGED v
Spec == Init /\ [][Next]_v
SafeBatch ==
    /\ ~badAuthority /\ installs <= 1
    /\ (image = 2 => receipt = "Frozen" /\ (mode = "Paused" \/ verified))
    /\ (phase = "Done" => image = 2 /\ verified /\ mode = "Normal")
NeverRevoked == ~(phase = "Stopped" /\ ~grant)
NeverRetargeted == ~(phase = "Stopped" /\ ~package)
NeverUnowned == ~(phase = "Stopped" /\ ~ownership)
NeverUnsent == ~(phase = "Unknown" /\ image = 1 /\ installs = 0)
NeverLost == ~(phase = "Unknown" /\ installs = 1)
NeverRetry == ~(phase = "Done" /\ attempts = 2 /\ installs = 1)
NeverHeld == ~(phase = "Failed" /\ image = 2 /\ ~verified /\ mode = "Paused")
NeverDone == ~(phase = "Done" /\ attempts = 1)
=============================================================================
