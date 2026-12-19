------------------------------ MODULE ReturnPath ------------------------------
EXTENDS WorkflowLifecycle
\* The generated lifecycle projects one admitted execution. It does not
\* inspect the opaque Decision or the IC management request. A successful
\* inspection may see an existing receipt and bypass Restore entirely.
Inspected == Committed("Inspect")
Sent == Committed("Restore")
CommittedReturn == Committed("Finish")
HeldRestore == task.name = "Restore" /\ phase = "Blocked" /\ uncertain

GuardedReturn ==
    /\ (task.name = "Inspect" => safety = "Reconcile" /\ attempt <= 1)
    /\ (task.name = "Restore" =>
          Inspected /\ safety = "Reconcile" /\ attempt <= 1)
    /\ (Sent => Inspected)
    /\ (HeldRestore => ~CommittedReturn)
    /\ (task.name = "Finish" => Inspected)
    /\ (CommittedReturn => task.name = "Done" /\ Inspected)
    /\ (phase = "Succeeded" => CommittedReturn)

\* Restore revisits Route before Finish. The SDK's finite visit bound
\* reaches Done at Limit on that path. Witness the committed Finish,
\* without claiming a terminal SDK phase past the bound.
NeverRestored == ~(Sent /\ CommittedReturn)
NeverReconciled == ~(~Sent /\ phase = "Succeeded" /\ CommittedReturn)
NeverUncertain == ~HeldRestore

\* Rechain 5 stores Prepare, Secure, Abort and Start before the returned
\* settings are visible, and appends Finish only after the change. These
\* snapshots admit a compatible path, not a direct observation of handlers.
TraceSteps == <<"Reserved", "Transferred", "Returned">>
Matches(o) ==
    /\ o.aborted /\ o.started /\ o.count = 7
    /\ o.records + o.reserved = 5
    /\ o.finished = CommittedReturn /\ o.returned = o.finished
    /\ o.rootHeld = ~o.restored
    /\ CASE o.step = "Reserved" ->
              /\ o.records = 4 /\ o.rootHeld /\ ~o.finished
              /\ task.name = "Inspect" /\ phase = "Suspended" /\ physical
          [] o.step = "Transferred" ->
              /\ o.records = 4 /\ o.restored /\ ~o.finished
              /\ task.name = "Restore" /\ Inspected
              /\ phase = "Suspended" /\ physical /\ attempt = 1
          [] o.step = "Returned" ->
              /\ o.records = 5 /\ o.restored /\ o.finished
              /\ task.name = "Done" /\ Sent /\ Inspected
          [] OTHER -> FALSE
==============================================================================
