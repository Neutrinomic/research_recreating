------------------------------ MODULE LaunchGate -----------------------------
EXTENDS Swap
CONSTANT SkipPreflight
VARIABLE evidence
all == <<vars, evidence>>
Checks == {"Canisters","GovernanceTerms","RootTerms","Supply","Issuance","Balances","Fees"}
\* The initial Swap state is dormant until the preflight permits activation.
\* Sample immutable configuration and honest ledgers with 0 or 1 mismatch.
Prepare ==
    /\ Init
    /\ evidence \in {Checks} \cup {Checks \ {bad} : bad \in Checks}
Gate ==
    /\ evidence \subseteq Checks
    /\ evidence' = IF evidence = Checks THEN {"Ready"}
                   ELSE IF SkipPreflight THEN {"Invalid"} ELSE {"Refused"}
    /\ UNCHANGED vars
Run == /\ evidence = {"Ready"} /\ Next /\ UNCHANGED evidence
GateNext == Gate \/ Run \/ UNCHANGED all
GateSpec == Prepare /\ [][GateNext]_all
LaunchSafe ==
    /\ evidence # {"Invalid"}
    /\ (evidence # {"Ready"} => accepted = Zero /\ stake = Zero /\ swept = Zero)
    /\ SaleSafe
NeverOpened == evidence # {"Ready"}
NeverRejected == evidence # {"Refused"}
==============================================================================
