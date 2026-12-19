------------------------------ MODULE Modes --------------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES book, note, valid
Modes == {"open", "ranked"}
Other(m) == IF m = "open" THEN "ranked" ELSE "open"

\* One authenticated player can submit placement key 7 in both modes.
\* Milli-ICPUSD. Each order holds one SOL at 101 plus a 10 bps fee ceiling.
Grant == 250000
Hold == 101000 + 101
Retire == 100000
Empty(n, started) ==
    [epoch |-> n, live |-> started, enrolled |-> FALSE, funded |-> FALSE,
     cash |-> 0, retired |-> 0, held |-> 0, receipt |-> 0]
Open == book["open"]
Ranked == book["ranked"]
Init ==
    /\ book = [m \in Modes |-> Empty(1, m = "open")]
    /\ note = "idle" /\ valid = TRUE

\* An idle round can be joined only before the manager starts it.
\* Funding a lobby entry early and adding money to a live round are forbidden.
Plan(m, generation, op) ==
    LET b == book[m]
        live == b.live /\ b.funded
        free == b.cash - b.held
        claim == [b EXCEPT !.cash = @ + Grant, !.funded = TRUE]
        accepted == [b EXCEPT !.held = Hold, !.receipt = 7]
        duplicate == b.receipt = 7 \/ (Fault = "shared" /\ book[Other(m)].receipt = 7)
    IN IF generation # b.epoch /\ Fault # "stale" THEN b
       ELSE CASE op = "grant" ->
               IF m = "open" /\ (~b.funded \/ Fault = "double") THEN claim ELSE b
          [] op = "join" ->
               IF ~b.live THEN [b EXCEPT !.enrolled = TRUE] ELSE b
          [] op = "start" ->
               IF b.live THEN b
               ELSE [IF b.enrolled THEN claim ELSE b EXCEPT !.live = TRUE]
          [] op = "newRound" ->
               IF b.live /\ b.epoch = 1 THEN Empty(2, FALSE) ELSE b
          [] op = "place" ->
               IF live /\ ~duplicate /\ free >= Hold THEN accepted ELSE b
          [] op = "cancel" ->
               IF b.held > 0 THEN [b EXCEPT !.held = 0] ELSE b
          [] op = "retire" ->
               IF live /\ b.retired = 0 /\ free >= Retire
               THEN [b EXCEPT !.cash = @ - Retire, !.retired = Retire] ELSE b
          [] op = "import" ->
               IF Fault = "import" /\ live /\ Open.funded
               THEN [b EXCEPT !.cash = @ + 1000] ELSE b

\* Check each observed post-image against the caller's original scope.
\* A cancelled receipt stays consumed even though its hold has gone.
Frame(m, generation, op, trap, after) ==
    LET b == book[m]
        arrived == after[m]
    IN IF trap \/ generation # b.epoch \/ op = "import" THEN after = book
       ELSE /\ after[Other(m)] = book[Other(m)]
            /\ CASE op = "place" ->
                     IF b.funded /\ b.receipt = 0
                     THEN arrived = [b EXCEPT !.receipt = 7, !.held = 101101]
                     ELSE arrived = b
                [] op = "cancel" -> arrived = [b EXCEPT !.held = 0]
                [] op = "retire" ->
                     IF b.funded /\ b.retired = 0
                     THEN arrived = [b EXCEPT !.cash = 150000, !.retired = 100000]
                     ELSE arrived = b
                [] op = "grant" ->
                     IF b.funded THEN arrived = b
                     ELSE arrived = [b EXCEPT !.funded = TRUE, !.cash = 250000]
                [] op = "join" ->
                     IF b.live THEN arrived = b ELSE arrived = [b EXCEPT !.enrolled = TRUE]
                [] op = "start" ->
                     IF b.live THEN arrived = b
                     ELSE arrived = [b EXCEPT !.live = TRUE, !.funded = b.enrolled,
                                            !.cash = IF b.enrolled THEN 250000 ELSE 0]
                [] op = "newRound" ->
                     IF b.live /\ b.epoch = 1 THEN arrived = Empty(2, FALSE)
                     ELSE arrived = b

Step(m, generation, op, trap) ==
    LET applied == [book EXCEPT ![m] = Plan(m, generation, op)]
        candidate == IF Fault = "cross" /\ op = "cancel" /\ book[m].held > 0
                     THEN [applied EXCEPT ![Other(m)].held = 0] ELSE applied
        committed == IC!Commit(book, candidate, ~trap, TRUE)
    IN /\ book' = committed
       /\ valid' = Frame(m, generation, op, trap, committed)
       /\ note' = CASE trap -> "rolledBack"
                    [] generation # book[m].epoch -> "oldCancel"
                    [] op = "import" -> "noImport"
                    [] op = "join" /\ Ranked.live -> "lateJoin"
                    [] op = "grant" /\ Open.funded -> "repeatGrant"
                    [] op = "place" /\ book[m].receipt = 7 -> "repeatOrder"
                    [] op = "newRound" /\ committed # book -> "advanced"
                    [] op = "retire" /\ Ranked.retired > 0 -> "repeatExit"
                    [] op = "start" /\ Ranked.live -> "repeatStart"
                    [] OTHER -> "idle"

GrantPlay == Step("open", 1, "grant", FALSE)
Enroll == Step("ranked", Ranked.epoch, "join", FALSE)
Start == Step("ranked", Ranked.epoch, "start", FALSE)
Import == Step("ranked", Ranked.epoch, "import", FALSE)
RetireCash == Step("ranked", Ranked.epoch, "retire", FALSE)
Place(m) == Step(m, book[m].epoch, "place", FALSE)
Cancel(m) == Step(m, book[m].epoch, "cancel", FALSE)
Trap == Ranked.held > 0 /\ Step("ranked", Ranked.epoch, "cancel", TRUE)
\* Restrict rollover to an outstanding old bid. This guarantees a real
\* earlier cancel exists for the identical numeric key in round two.
Rollover == Ranked.epoch = 1 /\ Ranked.held > 0 /\ Step("ranked", 1, "newRound", FALSE)
LateCancel == Ranked.epoch = 2 /\ Step("ranked", 1, "cancel", FALSE)
Next ==
    \/ GrantPlay \/ Enroll \/ Start \/ Import \/ RetireCash \/ Trap
    \/ \E m \in Modes : Place(m) \/ Cancel(m)
    \/ Rollover \/ LateCancel

ModeIsolation ==
    /\ valid /\ Open.live /\ Open.epoch = 1 /\ Open.retired = 0
    /\ Ranked.funded = (Ranked.enrolled /\ Ranked.live)
    /\ \A m \in Modes :
        LET b == book[m]
        IN /\ b.cash + b.retired = (IF b.funded THEN 250000 ELSE 0)
           /\ b.held <= b.cash /\ b.held \in {0, 101101}
           /\ b.retired \in {0, 100000} /\ b.receipt \in {0, 7}
           /\ (b.receipt = 7 => b.funded) /\ (b.held > 0 => b.receipt = 7)

Both == Open.held > 0 /\ Ranked.held > 0
NeverOverlap == ~(Both /\ Ranked.retired = 100000 /\ note = "noImport")
NeverDuplicate == ~(Open.receipt = 7 /\ Open.held = 0 /\ Ranked.receipt = 7
                    /\ Ranked.held = 0 /\ note = "repeatOrder")
NeverLateCancel == ~(Both /\ Ranked.epoch = 2 /\ note = "oldCancel")
NeverNoJoin == ~(Ranked.live /\ ~Ranked.enrolled /\ note = "lateJoin")
NeverRollback == ~(Both /\ note = "rolledBack")
NeverRollover == ~(note = "advanced" /\ Open.held > 0 /\ ~Ranked.live)
NeverRepeatClaim == ~(Both /\ note = "repeatGrant")
NeverRepeatExit == ~(Both /\ Ranked.retired = 100000 /\ note = "repeatExit")
NeverRepeatStart == ~(Both /\ Ranked.retired = 100000 /\ note = "repeatStart")
=============================================================================
