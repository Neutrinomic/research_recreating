--------------------------- MODULE RegisteredSerial -------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Fault
\* Two approved changing targets on V5. A registry edit can race any read.
\* Keep the durable client observations separate from what V5 committed.
VARIABLES base, done, sent, live, change, task, pc, lost, bad, profile
vars == <<base,done,sent,live,change,task,pc,lost,bad,profile>>
Targets == {1,2}
Expected == base + Cardinality(done)
Revision == base + Cardinality(live) + change
Budget == 4096
Prior == IF Fault = "Original" THEN base ELSE Expected
Capacity == base + Cardinality(Targets) <= Budget
Room == Prior < Budget /\ (Capacity \/ Fault = "PartialBudget")
Issuable == /\ Revision = Prior /\ Room
            /\ task \notin live /\ profile
Guard == Revision = Expected /\ Expected < Budget /\ profile /\ task \notin live
Init ==
    /\ base \in {21,4094,4095,4096}
    /\ done = {} /\ sent = {} /\ live = {} /\ lost = {}
    /\ change = 0 /\ profile = TRUE
    /\ pc = "Idle" /\ task = 0 /\ bad = FALSE
Race ==
    /\ pc \notin {"Complete","Held"} /\ change = 0 /\ profile
    /\ \/ /\ Revision < Budget /\ change' = 1 /\ UNCHANGED profile
       \/ /\ profile' = FALSE /\ UNCHANGED change
    /\ UNCHANGED <<base,done,sent,live,task,pc,lost,bad>>
Select ==
    /\ pc = "Idle"
    /\ task' \in (Targets \ done)
    /\ pc' = "Review"
    /\ UNCHANGED <<base,done,sent,live,change,profile,lost,bad>>
\* The surrounding KEEP and inventory checks are in RegisteredKeep.tla.
Review ==
    /\ pc = "Review"
    /\ pc' = IF Issuable THEN "Ready" ELSE "Held"
    /\ UNCHANGED <<base,done,sent,live,change,task,profile,lost,bad>>
Issue ==
    /\ pc = "Ready"
    /\ LET dispatch == Issuable \/ Fault = "SkipFinal"
       IN /\ pc' = IF dispatch THEN "Pending" ELSE "Held"
          /\ sent' = IF dispatch THEN sent \cup {task} ELSE sent
          /\ bad' = (bad \/ (dispatch /\ (~Guard \/ task \in sent \/ sent # done)))
    /\ UNCHANGED <<base,done,live,change,task,profile,lost>>
\* A conflict, miss or rejection may leave the prior pin unchanged. Any
\* actual write still needs V5's own compare and exchange.
Peer ==
    /\ pc = "Pending"
    /\ \E outcome \in {"Reply","Lost","Unsent"} :
       LET apply == outcome # "Unsent" /\ Guard
       IN /\ live' = IF apply THEN live \cup {task} ELSE live
          /\ lost' = IF outcome = "Reply" THEN lost ELSE lost \cup {task}
          /\ pc' = "Readback"
    /\ UNCHANGED <<base,done,sent,change,task,profile,bad>>
\* The first read after a lost reply can still show the old pin while
\* the request is in flight. A later peer commit is a separate event.
ReadEarly ==
    /\ pc="Pending" /\ Guard
    /\ pc'=IF Fault="EarlyAdvance" THEN "Idle" ELSE "Waiting"
    /\ lost'=lost \cup {task}
    /\ UNCHANGED <<base,done,sent,live,change,task,profile,bad>>
LateCommit ==
    /\ pc="Waiting" /\ pc'="LateReadback"
    /\ live'=IF Guard THEN live \cup {task} ELSE live
    /\ UNCHANGED <<base,done,sent,change,task,profile,bad,lost>>
\* A new profile request checks creation, pool, digest and management
\* version at both ends of a stable V5 read. Count a pin only after this.
Readback ==
    /\ pc \in {"Readback","LateReadback"}
    /\ LET exact == task \in live /\ profile /\ Revision = Expected + 1
           accept == exact \/ (Fault = "RevOnly" /\ Revision = Expected+1)
                     \/ (Fault = "HashOnly" /\ task \in live /\ profile)
           next == done \cup {task}
       IN /\ pc' = IF accept THEN (IF next = Targets THEN "Complete" ELSE "Idle")
                   ELSE IF Fault = "Continue" THEN "Idle" ELSE "Held"
          /\ bad' = (bad \/ (accept /\ ~exact))
          /\ done' = IF accept THEN next ELSE done
    /\ UNCHANGED <<base,sent,live,change,task,profile,lost>>
Next == Select \/ Race \/ Review \/ Issue \/ Peer \/ ReadEarly \/ LateCommit \/ Readback \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SerialPins ==
    /\ ~bad /\ done \subseteq live /\ live \subseteq sent
    /\ Cardinality(sent \ done) <= 1 /\ Revision <= Budget
    /\ (pc \in {"Idle","Review","Ready","Complete"} => sent = done)
    /\ (pc = "Complete" => done = Targets /\ Revision = base+2 /\ profile)
    /\ (~Capacity => sent = {})
    /\ (pc = "Held" => (~Capacity \/ change = 1 \/ ~profile \/ Expected = Budget \/ live # sent))
NeverDelayed == ~(pc = "LateReadback" /\ live = Targets /\ lost = Targets /\ done = {1})
NeverLateConflict == ~(pc = "LateReadback" /\ change=1 /\ live = {} /\ lost = {1})
NeverBoth == ~(pc = "Complete" /\ lost = Targets /\ task = 2)
NeverReverse == ~(pc = "Complete" /\ task = 1)
NeverLast == ~(pc = "Complete" /\ Revision = Budget)
NeverFull == ~(pc = "Held" /\ base = Budget /\ sent = {})
NeverShort == ~(pc = "Held" /\ base = 4095 /\ sent = {} /\ change = 0 /\ profile)
NeverAmbiguous == ~(pc = "Held" /\ live = {} /\ sent = {1} /\ lost = {1} /\ change=0 /\ profile)
NeverFalseIncrement == ~(pc = "Held" /\ live = {} /\ sent = {1} /\ change = 1 /\ Revision = Expected+1)
NeverConflict == ~(pc = "Held" /\ Cardinality(done)=1 /\ change=1)
NeverHashDrift == ~(pc = "Held" /\ live # done /\ profile /\ change=1)
NeverMissingProfile == ~(pc = "Held" /\ live # done /\ ~profile)
=============================================================================
