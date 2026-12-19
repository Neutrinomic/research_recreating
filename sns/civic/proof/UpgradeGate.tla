---------------------------- MODULE UpgradeGate ----------------------------
EXTENDS Naturals
C == INSTANCE ICClock
M == INSTANCE ICManagement
IC == INSTANCE ICRules
CONSTANTS TrustPermit, AllowShared
VARIABLES clock, app, job
vars == <<clock, app, job>>

\* One locked mandate for the correct predecessor with the verified bytes.
\* The controller set is fixed within this execution. A second controller
\* can read and manage the app but is not permitted by Civic's policy.
Sole == app.policy.controllers = {"root"}
Predecessor == M!CanRead(app,"root") /\ (Sole \/ AllowShared)
Day == C!Now(clock,"root")
Live == C!Live(clock,"root",8)
Init ==
    /\ clock = C!Start({"root"},7)
    /\ \E owners \in {{"root"}, {"root","installer"}} :
           app = M!Target("app","subnet",M!Policy(owners,{},{},FALSE),0)
    /\ job = [stage |-> "Checking", held |-> TRUE, paused |-> FALSE,
              drained |-> FALSE, permitted |-> FALSE, sentAt |-> 0,
              changed |-> FALSE, late |-> FALSE, reason |-> "", resumed |-> FALSE]

Expire ==
    /\ Live /\ clock' = C!Advance(clock,"root",8)
    /\ UNCHANGED <<app,job>>

\* Checking a shared controller must stop even before a pause request.
Check ==
    /\ job.stage = "Checking"
    /\ UNCHANGED <<clock,app>>
    /\ IF Live /\ Predecessor
       THEN job' = [job EXCEPT !.stage = "Pausing"]
       ELSE job' = [job EXCEPT !.stage = "Closed", !.held = FALSE,
                               !.reason = IF Live THEN "Stale" ELSE "Expired"]

\* Each case represents the dispatch flag and the app's two callback
\* counts. A busy app or an independently confirmed pause after a lost
\* reply cannot supply positive evidence of a complete drain.
Pause ==
    /\ job.stage = "Pausing"
    /\ UNCHANGED <<clock,app>>
    /\ \E empty \in BOOLEAN :
         job' = [job EXCEPT !.stage = "Recheck", !.paused = Live,
                            !.drained = Live /\ empty]

Authorize ==
    /\ job.stage = "Recheck"
    /\ UNCHANGED <<clock,app>>
    /\ IF Live /\ job.paused /\ job.drained /\ Predecessor
       THEN job' = [job EXCEPT !.stage = "Permit", !.permitted = TRUE]
       ELSE job' = [job EXCEPT !.stage = "Resume",
                               !.reason = IF Live THEN "Busy" ELSE "Expired"]

\* The Store's Sent record means authority to try, not an actual send.
\* The remote handler is a later turn, so the permit may have expired.
Dispatch ==
    /\ job.stage = "Permit"
    /\ UNCHANGED <<clock,app>>
    /\ \E status \in {0,1} :
         IF IC!Dispatched(Live \/ TrustPermit,status,TRUE,TRUE)
         THEN job' = [job EXCEPT !.stage = "Pending", !.sentAt = Day]
         ELSE job' = [job EXCEPT !.stage = "Resume",
                                 !.reason = IF Live THEN "Rejected" ELSE "Expired"]

\* A timely request can still succeed after expiry. A lost response
\* with the old image gives no authority to unlock or issue a second call.
Management ==
    /\ job.stage = "Pending"
    /\ UNCHANGED <<clock,app>>
    /\ \E applied, lost \in BOOLEAN :
         job' = [job EXCEPT !.changed = applied, !.late = ~Live /\ applied,
                            !.stage = IF lost THEN "Uncertain"
                                      ELSE IF applied THEN "Confirm" ELSE "Resume",
                            !.reason = IF ~lost /\ ~applied THEN "Rejected" ELSE ""]

Confirm ==
    /\ job.stage = "Confirm" \/ (job.stage = "Uncertain" /\ job.changed /\ Sole)
    /\ UNCHANGED <<clock,app>>
    /\ job' = [job EXCEPT !.stage = "Closed", !.held = FALSE, !.reason = "Done"]

\* Resume only records a proven reply or a skipped pause. An inconclusive
\* reply can leave the task waiting under its original lock.
Resume ==
    /\ job.stage = "Resume"
    /\ UNCHANGED <<clock,app>>
    /\ job' = [job EXCEPT !.stage = "Release", !.resumed = job.paused]
Release ==
    /\ job.stage = "Release"
    /\ UNCHANGED <<clock,app>>
    /\ job' = [job EXCEPT !.stage = "Closed", !.held = FALSE]

Next ==
    \/ Expire \/ Check \/ Pause \/ Authorize \/ Dispatch
    \/ Management \/ Confirm \/ Resume \/ Release \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* paused is the historical pause observation, not the current app flag.
UpgradeGateSafe ==
    /\ job.held = (job.stage # "Closed")
    /\ (~Sole => job.stage \in {"Checking","Closed"} /\ ~job.paused)
    /\ (job.permitted => Sole /\ job.paused /\ job.drained)
    /\ (job.sentAt # 0 => job.permitted /\ job.sentAt < 8)
    /\ (job.changed => job.sentAt # 0 /\ ~job.resumed)
    /\ (job.reason = "Done" => job.changed)
    /\ (~job.held /\ job.paused /\ ~job.changed => job.resumed)
    /\ (job.reason = "Expired" => job.sentAt = 0)

NeverSharedDenial == ~(~Sole /\ ~job.held /\ job.reason = "Stale")
NeverBusyResume == ~(~job.held /\ job.resumed /\ job.reason = "Busy")
NeverPausedExpiry == ~(~job.held /\ job.resumed /\ ~job.permitted /\ job.reason = "Expired")
NeverPermitExpiry == ~(~job.held /\ job.resumed /\ job.permitted /\ job.reason = "Expired")
NeverLateInstall == ~(~job.held /\ job.late /\ job.sentAt = 7 /\ job.reason = "Done")
NeverUncertainHold == ~(~Live /\ job.stage = "Uncertain" /\ ~job.changed /\ job.held)
NeverSuccess == ~(~job.held /\ job.changed /\ job.reason = "Done")
=============================================================================
