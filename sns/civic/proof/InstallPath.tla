--------------------------- MODULE InstallPath -------------------------------
EXTENDS WorkflowLifecycle
\* One execution. An accepted handler result can carry either an approval
\* or a refusal. Only Confirm means success, never the Done node by itself.
Checked == Committed("Inspect") /\ Committed("Check")
Rechecked == Checked /\ Committed("PauseApp") /\ Committed("Recheck")
Reviewed == Rechecked /\ Committed("Authorize")
\* An accepted Authorize task can still yield a denial. Only an entry
\* into the Install branch requires a permit in this projection.
EnteredInstall == task.name = "Install" \/ Committed("Install")
Applied == Committed("Install") /\ Committed("Confirm")
Released == Committed("Resume") /\ Committed("Release")
InstallHeld == task.name = "Install" /\ phase = "Blocked" /\ uncertain

GuardedInstall ==
    /\ (Committed("Check") => Committed("Inspect"))
    /\ (task.name = "PauseApp" => Checked)
    /\ (task.name = "Authorize" => Rechecked)
    /\ (task.name = "Install" =>
          Reviewed /\ safety = "Reconcile" /\ attempt <= 1)
    /\ (InstallHeld => ~Committed("Release") /\ ~Committed("Confirm"))
    /\ (Committed("Install") => Reviewed)
    /\ (Committed("Confirm") => Committed("Install") /\ ~Committed("Resume"))
    /\ (Committed("Release") => Reviewed /\ Committed("Resume") /\ ~Applied)
    /\ (phase = "Succeeded" => (Applied \/ Released) /\ ~(Applied /\ Released))

NeverApplied == ~(phase = "Succeeded" /\ Applied)
NeverRefused == ~(phase = "Succeeded" /\ Committed("Install") /\ Released)
NeverUncertain == ~InstallHeld

\* Rechain 5 records the job under its proposal ID. Check, Authorize
\* and Confirm consume a reserved record apiece. The scenario also checks
\* the immutable mandate, sole controller, dispatch window and module bytes.
TraceSteps == <<"Pausing", "Sent", "Installed", "Done">>
Matches(o) ==
    /\ o.count = 7 /\ o.sole /\ o.inWindow
    /\ o.records + o.reserved = 4
    /\ o.checked = Checked /\ o.permitted = EnteredInstall /\ o.confirmed = Applied
    /\ o.paused = ~o.newRelease
    /\ CASE o.step = "Pausing" ->
              /\ task.name = "PauseApp" /\ o.records = 2 /\ o.checked /\ o.paused
              /\ phase = "Suspended" /\ physical
          [] o.step = "Sent" ->
              /\ task.name = "Install" /\ o.records = 3 /\ o.permitted /\ o.paused
              /\ phase = "Handling" /\ physical
          [] o.step = "Installed" ->
              /\ task.name = "Install" /\ o.records = 3 /\ o.newRelease
              /\ attempt = 1 /\ phase = "Suspended" /\ physical
          [] o.step = "Done" ->
              /\ phase = "Succeeded" /\ o.records = 4 /\ o.confirmed /\ o.newRelease
          [] OTHER -> FALSE
==============================================================================
