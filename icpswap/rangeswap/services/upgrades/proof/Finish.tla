------------------------------ MODULE Finish ------------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES phase, room, standalone, mode, sdk, verified, custody, writes, retries
v == <<phase,room,standalone,mode,sdk,verified,custody,writes,retries>>
Init ==
    /\ phase = "Review" /\ mode = "Original" /\ sdk = "On"
    /\ room \in BOOLEAN /\ standalone \in BOOLEAN
    /\ verified = FALSE /\ custody = "Exact" /\ writes = 0 /\ retries = 0
Fence ==
    /\ phase = "Review"
    /\ (room \/ Fault = "SkipLimit") /\ (standalone \/ Fault = "SkipPin")
    /\ mode' = "Paused" /\ sdk' = "Off" /\ phase' = "Verify"
    /\ UNCHANGED <<room,standalone,verified,custody,writes,retries>>
Drift ==
    /\ phase \in {"Verify","Unpause","Restoring","Opening","Cleanup"}
    /\ custody = "Exact" /\ custody' \in {"Donation","Unexplained"}
    /\ UNCHANGED <<phase,room,standalone,mode,sdk,verified,writes,retries>>
Verify ==
    /\ phase = "Verify" /\ custody = "Exact" /\ verified' = TRUE
    /\ phase' = "Unpause"
    /\ UNCHANGED <<room,standalone,mode,sdk,custody,writes,retries>>
Unpause ==
    /\ phase = "Unpause" /\ custody = "Exact" /\ sdk' = "On"
    /\ phase' \in {"Unpause","Opening"}
    /\ UNCHANGED <<room,standalone,mode,verified,custody,writes,retries>>
Restore ==
    /\ phase = "Opening" /\ custody = "Exact" /\ phase' = "Restoring"
    /\ \/ /\ mode' = "Original" /\ writes' = writes + 1
       \/ /\ UNCHANGED <<mode,writes>>
    /\ UNCHANGED <<room,standalone,sdk,verified,custody,retries>>
Retry ==
    /\ phase = "Restoring" /\ retries = 0 /\ retries' = 1
    /\ phase' = IF Fault = "Resend" THEN "Opening" ELSE "Restoring"
    /\ UNCHANGED <<room,standalone,mode,sdk,verified,custody,writes>>
Reconcile ==
    /\ phase = "Restoring" /\ mode = "Original" /\ sdk = "On"
    /\ custody = "Exact" /\ phase' = "Cleanup"
    /\ UNCHANGED <<room,standalone,mode,sdk,verified,custody,writes,retries>>
Remove ==
    /\ phase = "Cleanup"
    /\ (custody = "Exact" \/ (Fault = "Forgive" /\ custody = "Donation"))
    /\ phase' = "Done"
    /\ UNCHANGED <<room,standalone,mode,sdk,verified,custody,writes,retries>>
Next == Fence \/ Drift \/ Verify \/ Unpause \/ Restore \/ Retry \/ Reconcile \/ Remove \/ UNCHANGED v
Spec == Init /\ [][Next]_v
SafeFinish ==
    /\ (phase # "Review" => room /\ standalone)
    /\ writes <= 1
    /\ (writes > 0 => verified /\ sdk = "On")
    /\ (phase = "Done" => custody = "Exact" /\ verified /\ mode = "Original" /\ writes = 1)
NeverDone == ~(phase = "Done" /\ retries = 1)
NeverUnsent == ~(phase = "Restoring" /\ mode = "Paused" /\ retries = 1)
NeverDrift == ~(phase = "Cleanup" /\ custody = "Donation")
NeverLost == ~(phase = "Unpause" /\ sdk = "On")
NeverOpenDrift == ~(phase = "Restoring" /\ custody = "Unexplained" /\ mode = "Original")
=============================================================================
