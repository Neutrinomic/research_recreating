------------------------------ MODULE CivicKeep -----------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES paused, account, installed, rejected, poll, event
vars == <<paused, account, installed, rejected, poll, event>>
\* A single blocked debit with an immutable memo and one open motion.
\* A stopped ledger has not executed the request. Only the authenticated
\* terminal confirmation permits a later, drained KEEP in this history.
Waiting == [hold |-> 1, paid |-> 0, journal |-> 1, memo |-> 42]
Settled == [hold |-> 0, paid |-> 1, journal |-> 2, memo |-> 42]
Open == [total |-> 3, yes |-> 1, held |-> 1, records |-> 2]
Adopted == [total |-> 3, yes |-> 2, held |-> 0, records |-> 3]
Init ==
    /\ paused = FALSE /\ account = Waiting /\ poll = Open
    /\ installed = FALSE /\ rejected = FALSE /\ event = "Initial"
Switch ==
    /\ paused' = ~paused /\ event' = IF paused THEN "Resume" ELSE "Pause"
    /\ UNCHANGED <<account, installed, rejected, poll>>
Recover ==
    /\ ~paused /\ account = Waiting
    /\ account' = Settled /\ event' = "Receipt"
    /\ UNCHANGED <<paused, installed, rejected, poll>>
\* The SDK drops the old one-shot after detaching the root. A guard
\* which tries to read that root traps, rolling back a drained KEEP.
Rearm(bound) == bound \/ Fault = "Detached"
Keep ==
    /\ paused /\ ~installed
    /\ LET ready == account.hold = 0 \/ Fault = "SkipDrain"
       IN /\ installed' = IC!Commit(installed, TRUE, ready /\ ~Rearm(FALSE), TRUE)
          /\ rejected' = (rejected \/ ~ready)
          /\ paused' = ~ready /\ event' = IF ready THEN "Restore" ELSE "Rejected"
          /\ account' = IF ~ready /\ Fault = "LoseHold" THEN Settled ELSE account
          /\ poll' = IF ready /\ Fault = "Reset" THEN Adopted ELSE poll
Vote ==
    /\ installed /\ ~paused /\ poll = Open
    /\ poll' = Adopted /\ event' = "Write"
    /\ UNCHANGED <<paused, account, installed, rejected>>
Next == Switch \/ Recover \/ Keep \/ Vote \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
KeepSafe ==
    /\ (installed => account = Settled)
    /\ (event = "Rejected" => account = Waiting /\ paused /\ ~installed)
    /\ (event = "Restore" => installed /\ poll = Open /\ ~paused)
    /\ (poll = Adopted => installed /\ account = Settled)
NeverRejected == event # "Rejected"
NeverResume == ~(rejected /\ event = "Resume" /\ account = Waiting)
NeverRestore == ~(rejected /\ event = "Restore")
NeverWrite == ~(rejected /\ event = "Write")
=============================================================================
