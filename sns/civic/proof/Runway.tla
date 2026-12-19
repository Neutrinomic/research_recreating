----------------------------- MODULE Runway -----------------------------
EXTENDS Integers
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES mandate, base, poll, exit, edit, written, held, stable, seats, event
vars == <<mandate, base, poll, exit, edit, written, held, stable, seats, event>>

\* One 10,000-seat critical proposal, one unrelated ordinary member edit
\* and one other member's dissolution plus paired fee and payout. Sample
\* retained prefixes around each independent cutoff. Pages and direct votes
\* are counted in groups. They are separate IC messages in Civic.
High == 10000
Pages == 79
Limit == 2100000
Ordinary == Limit - 5 * High
SeatLimit == 5000000
\* A fee change uses one record. A grant or upgrade uses a start and
\* a receipt. A first unused approval can instead expire in one record.
DecisionCost == Pages + High + 1
FullCost == DecisionCost + mandate
Used(p) == CASE p = "New" -> 0 [] p = "Building" -> 1 [] p = "Cancelled" -> 2
             [] p = "Open" -> 1 + Pages [] p = "Quiet" -> 2 + Pages
             [] p = "Voted" -> Pages + High [] p = "Closed" -> DecisionCost
             [] p \in {"Started","Expired"} -> DecisionCost + 1
             [] p = "Executed" -> FullCost
Due(p) == CASE p = "Building" -> Pages + High + mandate
            [] p = "Open" -> High + mandate [] p = "Voted" -> 1 + mandate
            [] p = "Closed" -> mandate [] p = "Started" -> 1 [] OTHER -> 0
ExitDue(e) == IF e < 2 THEN 0 ELSE 5 - e
Cost(p) == IF p = "New" THEN 0 ELSE High
Prefix(n, cells, p) == [logs |-> n, seats |-> cells, stage |-> p]

Init ==
    /\ mandate \in {1,2}
    /\ base \in {Prefix(249999, 0, "New"),
                 Prefix(Ordinary-FullCost, SeatLimit-High, "New"),
                 Prefix(Ordinary-FullCost+1, 0, "New"),
                 Prefix(Ordinary, 0, "New"), Prefix(249999, SeatLimit-High+1, "New"),
                 Prefix(Limit-FullCost-5, SeatLimit-High, "Voted")}
    /\ poll = base.stage /\ exit = 0 /\ edit = 0
    /\ written = base.logs + Used(poll) /\ held = Due(poll)
    /\ stable = written /\ seats = base.seats + Cost(poll)
    /\ event = "Initial"

\* Heap owners and stable history share the commit decision. A physical
\* allocation trap rolls back both. A configured logical refusal cannot
\* remove an existing reservation. The Takt receipt is assumed exact.
Write(p,e,d,count,delta,cells,priority,label) ==
    LET need == written + count + held + delta
        max == IF priority \/ Fault = "SpendExit" THEN Limit ELSE Ordinary
        room == need <= max /\ held + delta >= 0
        capacity == seats + cells <= SeatLimit \/ Fault = "IgnoreSeats"
        ok == room /\ capacity
    IN /\ UNCHANGED <<mandate,base>>
       /\ \E fits \in BOOLEAN :
          /\ poll' = IC!Commit(poll,p,ok,fits)
          /\ exit' = IC!Commit(exit,e,ok,fits)
          /\ edit' = IC!Commit(edit,d,ok,fits)
          /\ written' = IC!Commit(written,written+count,ok,fits)
          /\ held' = IC!Commit(held,held+delta,ok,fits)
          /\ stable' = IC!Commit(stable,stable+count,ok,fits \/ Fault = "Torn")
          /\ seats' = IC!Commit(seats,seats+cells,ok,fits)
          /\ event' = IF ~ok THEN
                          IF delta < 0 THEN "LostReservation"
                          ELSE IF ~capacity THEN "SeatRefusal" ELSE "LogRefusal"
                       ELSE IF ~fits THEN "Trap"
                       ELSE IF ~priority /\ need > Ordinary THEN "UsedProtected"
                       ELSE label

Proposal ==
    \/ /\ poll = "New"
       /\ Write("Building",exit,edit,1,10079+mandate,High,FALSE,"Submit")
    \/ /\ poll = "Building"
       /\ Write("Cancelled",exit,edit,1,-10079-mandate,0,TRUE,"Cancelled")
    \/ /\ poll = "Building"
       /\ Write("Open",exit,edit,Pages,-Pages,0,TRUE,"Published")
    \/ /\ poll = "Open"
       /\ Write("Quiet",exit,edit,1,-High-mandate,0,TRUE,"Quiet")
    \/ /\ poll = "Open"
       /\ Write("Voted",exit,edit,High-1,1-High,0,TRUE,"Voted")
    \/ /\ poll = "Voted"
       /\ Write("Closed",exit,edit,1,-1,0,TRUE,"Closed")
    \/ /\ poll = "Closed"
       /\ Write("Expired",exit,edit,1,-mandate,0,TRUE,"Expire")
    \/ /\ poll = "Closed" /\ mandate = 2
       /\ Write("Started",exit,edit,1,-1,0,TRUE,"Start")
    \/ /\ (poll = "Closed" /\ mandate = 1) \/ poll = "Started"
       /\ Write("Executed",exit,edit,1,-1,0,TRUE,"Executed")

Withdrawal ==
    /\ exit < 5
    /\ Write(poll,exit+1,edit,1,IF exit = 0 THEN 0 ELSE IF exit = 1 THEN 3 ELSE -1,
             0,TRUE,"Exit")
Edit == /\ edit = 0 /\ Write(poll,exit,1,1,0,0,FALSE,"Edit")
Next == Proposal \/ Withdrawal \/ Edit \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

RunwaySafe ==
    /\ written = stable /\ written = base.logs + Used(poll) + exit + edit
    /\ held = Due(poll) + ExitDue(exit)
    /\ written + held <= Limit /\ held >= 0
    /\ seats = base.seats + Cost(poll) /\ seats <= SeatLimit
    /\ event \notin {"LostReservation","UsedProtected"}
NeverBeyondOld == ~(base.logs = 249999 /\ stable > 250000 /\ poll = "Closed")
NeverFinalExit == ~(stable = Limit /\ held = 0 /\ poll = "Executed" /\ exit = 5)
NeverFullPoll == ~(poll = "Executed" /\ written = Ordinary /\ exit = 0 /\ edit = 0)
NeverLogRefusal == ~(event = "LogRefusal" /\ written = Ordinary)
NeverSeatRefusal == ~(event = "SeatRefusal" /\ stable < Ordinary)
NeverCancelled == ~(poll = "Cancelled" /\ held = 0 /\ seats = SeatLimit)
NeverQuiet == ~(poll = "Quiet" /\ held = 0 /\ edit = 1)
NeverTrap == ~(event = "Trap" /\ poll = "Voted" /\ exit = 2)
=========================================================================
