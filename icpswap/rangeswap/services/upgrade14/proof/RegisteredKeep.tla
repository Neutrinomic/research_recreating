--------------------------- MODULE RegisteredKeep ---------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES s, drift
vars == <<s,drift>>
\* One active, changing pool on a reviewed C13 -> C14 path. The registry
\* budget and binding checks are expanded in RegisteredSerial and Plan.
\* Each workflow stage represents a durable journal boundary. No operation
\* loads a snapshot, rewinds a ledger or resends an ambiguous request.
Init ==
    /\ drift = ""
    /\ s = [pc |-> "Admitted", fenced |-> FALSE, paused |-> FALSE, drained |-> FALSE,
            stopped |-> FALSE, backup |-> FALSE, intent |-> FALSE,
            image |-> 13, pin |-> 13, checks |-> 0, installCalls |-> 0,
            regCalls |-> 0, openCalls |-> 0, readback |-> FALSE,
            verifiedOpen |-> FALSE, lost |-> {}, breach |-> FALSE]
\* One external change at any observation boundary. Holds are deliberately
\* absorbing. Even authority and policy drift leave the journal in place.
Drift ==
    /\ drift = "" /\ s.pc \notin {"Done","Held"}
    /\ drift' \in ({"Authority","Custody","Policy","Controllers","Revision"}
         \cup (IF s.backup THEN {"Snapshot"} ELSE {})
         \cup (IF s.pin=14 THEN {"Profile"} ELSE {}))
    /\ UNCHANGED s

Allowed == drift \notin {"Authority","Policy","Controllers","Revision"}
Intact == drift # "Custody"
Backup == s.backup /\ drift # "Snapshot"
Registered == s.pin=14 /\ s.image=14 /\ drift # "Profile"
\* Capture the independent audit truth at each irreversible decision.
\* Later interference cannot retroactively invalidate an earlier write.
Advance(x) == s'=x /\ UNCHANGED drift
Move(p) == Advance([s EXCEPT !.pc=p])
Audit(x,ok) == Advance([x EXCEPT !.breach=(@ \/ ~ok)])
Closed == s.fenced /\ s.paused /\ s.drained
Open == ~s.stopped /\ ~s.paused /\ ~s.fenced
Source == s.pin=13 /\ s.image=13
Confirmed == Registered /\ s.readback /\ s.checks=2
Hold == Move("Held")
Mark(k,missed) == IF missed THEN s.lost \cup {k} ELSE s.lost

Fence ==
    /\ s.pc="Admitted" /\ Allowed /\ Source
    /\ Advance([s EXCEPT !.fenced=TRUE, !.paused=TRUE, !.pc="Drain"])
Drain ==
    /\ s.pc="Drain" /\ Allowed /\ Source
    /\ \/ Hold \* drain timeout
       \/ Advance([s EXCEPT !.drained=TRUE, !.pc="Stop"])
Stop ==
    /\ s.pc="Stop" /\ Allowed /\ Source /\ Closed /\ Intact
    /\ Advance([s EXCEPT !.stopped=TRUE, !.pc="Backup"])
Snapshot ==
    /\ (s.pc="Backup" \/ (Fault="EarlySnapshot" /\ s.pc="Drain"))
    /\ Allowed /\ Source /\ Intact
    /\ \E missed \in BOOLEAN :
        Audit([s EXCEPT !.backup=TRUE, !.lost=Mark("Backup",missed),
                        !.pc=IF missed THEN "Held" ELSE "Ready"],
              Closed /\ s.stopped /\ ~s.backup)
Journal ==
    /\ s.pc="Ready" /\ Allowed /\ Source /\ Closed /\ s.stopped /\ Backup /\ Intact
    /\ Advance([s EXCEPT !.intent=TRUE, !.pc="Installing"])
Install ==
    /\ (s.pc="Installing" \/ (Fault="NoIntent" /\ s.pc="Ready")
         \/ (Fault="ResendKeep" /\ s.pc="Installed" /\ "Keep" \in s.lost))
    /\ (Allowed \/ Fault="SkipAuthority") /\ Source /\ Closed /\ s.stopped /\ Backup /\ Intact
    /\ \E outcome \in {"Reply","Lost","Unsent"} :
        Audit([s EXCEPT !.installCalls=@+1, !.pc="Installed",
                        !.image=IF outcome="Unsent" THEN 13 ELSE 14,
                        !.paused=(outcome="Unsent"), !.lost=Mark("Keep",outcome#"Reply")],
              Allowed /\ s.intent /\ s.installCalls=0)
Restart ==
    /\ s.pc="Installed" /\ Allowed /\ Backup /\ s.stopped /\ s.fenced
    /\ IF s.image=14 THEN Advance([s EXCEPT !.stopped=FALSE, !.pc="Verify"]) ELSE Hold
Verify ==
    /\ s.pc="Verify" /\ Allowed /\ Backup /\ ~s.stopped /\ s.fenced
    /\ (Intact \/ Fault="SkipCustody") /\ s.image=14 /\ s.pin=13
    /\ Audit([s EXCEPT !.checks=2, !.paused=TRUE, !.pc="Checked"], Intact)
\* Both original and successor Wire inventories must match before the
\* journal records that one confirmation might be sent.
JournalPin ==
    /\ (s.pc="Checked" \/ (Fault="EarlyPin" /\ s.pc="Verify"))
    /\ Allowed /\ Backup /\ Intact /\ s.fenced /\ s.image=14 /\ s.pin=13
    /\ Move("Recording")
Register ==
    /\ (s.pc="Recording" \/ (Fault="ResendPin" /\ s.pc="Observe" /\ "Pin" \in s.lost))
    /\ Allowed /\ Backup /\ Intact /\ s.fenced /\ s.image=14 /\ s.pin=13
    /\ \E outcome \in {"Reply","Lost","Unsent","Rejected"} :
        Audit([s EXCEPT !.regCalls=@+1, !.pc=IF outcome="Rejected" THEN "Held" ELSE "Observe",
                        !.pin=IF outcome \in {"Reply","Lost"} THEN 14 ELSE 13,
                        !.lost=Mark("Pin",outcome \in {"Lost","Unsent"})],
              s.checks=2 /\ Closed /\ ~s.stopped /\ s.regCalls=0)
Observe ==
    /\ s.pc="Observe" /\ Allowed /\ Backup /\ Intact /\ Closed
    /\ IF Registered \/ Fault="BlindPin"
       THEN Audit([s EXCEPT !.readback=TRUE, !.pc="Registered"],Registered)
       ELSE Hold
Unpause ==
    /\ (s.pc="Registered" \/ (Fault="TrustReply" /\ s.pc="Observe" /\ s.pin=14))
    /\ Allowed /\ Backup /\ Intact /\ Closed
    /\ (Confirmed \/ (Fault="TrustReply" /\ Registered))
    /\ Audit([s EXCEPT !.paused=FALSE, !.pc="Dispatching"],Confirmed)
JournalMode ==
    /\ s.pc="Dispatching" /\ Allowed /\ Backup /\ Intact /\ Confirmed
    /\ s.fenced /\ ~s.paused /\ ~s.stopped
    /\ Move("Opening")
Restore ==
    /\ (s.pc="Opening" \/ (Fault="ResendOpen" /\ s.pc="Restoring" /\ "Open" \in s.lost))
    /\ Allowed /\ Backup /\ Intact /\ s.fenced /\ ~s.paused
    /\ (Confirmed \/ Fault="SkipProfile")
    /\ \E outcome \in {"Reply","Lost","Unsent"} :
        Audit([s EXCEPT !.openCalls=@+1, !.pc="Restoring", !.fenced=(outcome="Unsent"),
                        !.lost=Mark("Open",outcome#"Reply")],Confirmed /\ s.openCalls=0)
InspectOpen ==
    /\ s.pc="Restoring" /\ Allowed /\ Backup /\ Intact /\ Confirmed
    /\ IF Open THEN Advance([s EXCEPT !.verifiedOpen=TRUE, !.pc="Cleanup"]) ELSE Hold
Cleanup ==
    /\ (s.pc="Cleanup" \/ (Fault="EarlyClear" /\ s.pc="Restoring" /\ Open))
    /\ Allowed /\ Open /\ Confirmed
    /\ (Backup \/ Fault="OtherSnapshot")
    /\ (Intact \/ Fault="ForgetDrift")
    /\ Audit([s EXCEPT !.backup=FALSE, !.pc="Done"],Backup /\ Intact /\ s.verifiedOpen)

Next == Drift \/ Fence \/ Drain \/ Stop \/ Snapshot \/ Journal \/ Install
        \/ Restart \/ Verify \/ JournalPin \/ Register \/ Observe \/ Unpause
        \/ JournalMode \/ Restore \/ InspectOpen \/ Cleanup \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
GuardedKeep ==
    /\ ~s.breach /\ s.installCalls <= 1 /\ s.regCalls <= 1 /\ s.openCalls <= 1
    /\ (s.installCalls=1 => s.intent /\ (s.backup \/ s.pc="Done"))
    /\ (s.regCalls=1 => s.image=14 /\ s.checks=2)
    /\ (s.pin=14 => s.regCalls=1)
    /\ (s.openCalls=1 => s.readback /\ s.pin=14)
    /\ (s.image=14 /\ ~s.fenced => s.readback /\ s.pin=14 /\ s.openCalls=1)
    /\ (s.pc="Done" => s.verifiedOpen /\ Open /\ Confirmed /\ ~s.backup /\ drift="")
NeverComplete == ~(s.pc="Done" /\ s.lost={})
NeverRecovered == ~(s.pc="Done" /\ s.lost={"Keep","Pin","Open"})
NeverNoSnapshotReceipt == ~(s.pc="Held" /\ s.lost={"Backup"} /\ s.backup)
NeverNoKeep == ~(s.pc="Held" /\ "Keep" \in s.lost /\ s.image=13 /\ s.backup)
NeverNoPin == ~(s.pc="Held" /\ "Pin" \in s.lost /\ s.pin=13 /\ s.fenced)
NeverNoOpen == ~(s.pc="Held" /\ "Open" \in s.lost /\ s.fenced)
NeverNoDrain == ~(s.pc="Held" /\ ~s.backup /\ ~s.drained)
NeverNoProfile == ~(s.pc="Held" /\ drift="Profile" /\ s.pin=14 /\ ~s.readback)
NeverAfterOpenDrift == ~(s.pc="Cleanup" /\ drift="Custody" /\ s.backup)
=============================================================================
