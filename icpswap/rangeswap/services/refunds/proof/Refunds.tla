----------------------------- MODULE Refunds -----------------------------
EXTENDS Naturals, ICRules
CONSTANT RetryUnknown, AllowOperator, IgnoreRevision
VARIABLES phase, tries, paid, authority, revision, signed, unsafe, stopped
vars == <<phase, tries, paid, authority, revision, signed, unsafe, stopped>>
Assets == {1, 2}
Init ==
    /\ phase = <<"Ready", "Ready">> /\ tries = <<0, 0>> /\ paid = <<0, 0>>
    /\ authority = "Owner" /\ revision = 1 /\ signed = 1
    /\ unsafe = FALSE /\ stopped = FALSE

\* The local journal commits the exact request before the transport starts.
\* A second token may proceed once its predecessor has a terminal outcome.
Begin(i) ==
    /\ ~stopped /\ (i = 1 \/ phase[1] = "Paid")
    /\ (authority = "Owner" \/ AllowOperator)
    /\ (signed = revision \/ IgnoreRevision)
    /\ tries[i] < 2
    /\ (phase[i] \in {"Ready", "Refused"} \/ (RetryUnknown /\ phase[i] = "Unknown"))
    /\ phase' = [phase EXCEPT ![i] = "Intent"]
    /\ tries' = [tries EXCEPT ![i] = @ + 1]
    /\ unsafe' = (unsafe \/ authority # "Owner" \/ signed # revision \/ phase[i] = "Unknown")
    /\ UNCHANGED <<paid, authority, revision, signed, stopped>>
Observe(i, s) ==
    /\ ~stopped /\ phase[i] = "Intent"
    /\ phase' = [phase EXCEPT ![i] = s]
    /\ paid' = [paid EXCEPT ![i] = @ + (IF s = "Refused" THEN 0 ELSE 1)]
    /\ revision' = revision + 1
    /\ UNCHANGED <<tries, authority, signed, unsafe, stopped>>
Reconcile(i) ==
    /\ ~stopped /\ phase[i] = "Unknown"
    /\ phase' = [phase EXCEPT ![i] = "Paid"]
    /\ UNCHANGED <<tries, paid, authority, revision, signed, unsafe, stopped>>
Refresh ==
    /\ authority = "Owner" /\ signed # revision /\ signed' = revision
    /\ UNCHANGED <<phase, tries, paid, authority, revision, unsafe, stopped>>
Other ==
    /\ authority = "Owner" /\ authority' = "Operator"
    /\ UNCHANGED <<phase, tries, paid, signed, revision, unsafe, stopped>>
Restart ==
    /\ stopped' = ~stopped
    /\ UNCHANGED <<phase, tries, paid, authority, revision, signed, unsafe>>
Next == Refresh \/ Other \/ Restart \/ (\E i \in Assets :
        Begin(i) \/ Reconcile(i) \/ (\E s \in {"Paid", "Unknown", "Refused"} : Observe(i, s)))
Spec == Init /\ [][Next]_vars
SafeRefunds ==
    /\ ~unsafe
    /\ \A i \in Assets : paid[i] = (IF phase[i] \in {"Paid", "Unknown"} THEN 1 ELSE 0)
NeverInterrupted == ~(stopped /\ phase = <<"Paid", "Unknown">>)
NeverRetried == ~(tries = <<1, 2>> /\ phase = <<"Paid", "Paid">>)
NeverAmbiguous == ~(stopped /\ phase[1] = "Intent")
NeverRefused == ~(phase = <<"Paid", "Refused">>)
NeverCompleted == ~(phase = <<"Paid", "Paid">> /\ tries = <<1, 1>>)
==========================================================================
