-------------------------- MODULE RangeOrders --------------------------
EXTENDS Naturals, ICRules
CONSTANT SkipFinalCheck

\* J13/J14. One owner and one position. Prices can move between worker
\* selection and execution. Settlement begins after this model's exit.
Ticks == {0, 59, 60, 120, 179, 180, 181}
Lower == 60
Upper == 180
Limit == 120
Fee == 1
Tokens == {1, 2}
Zero == <<0, 0>>

Eligible(side, t) ==
    IF side = "Upper" THEN t < Lower /\ Lower < Limit /\ Limit <= Upper
    ELSE t > Upper /\ Lower <= Limit /\ Limit < Upper

Converted(side, t) == IF side = "Upper" THEN t >= Upper ELSE t < Lower

\* Symbolic gross amounts, including a fee-sized residual near the upper
\* edge. The price formulas and the ledger are separate obligations.
Gross(t) ==
    CASE t <= Lower -> <<4, 0>>
      [] t = 120    -> <<2, 2>>
      [] t = 179    -> <<1, 3>>
      [] OTHER      -> <<0, 4>>

VARIABLES tick, book, trapped, bounced, late, refused
vars == <<tick, book, trapped, bounced, late, refused>>
Closed == book.phase \in {"Canceled", "Filled"}

Init ==
    /\ tick = 0
    /\ book = [phase |-> "Open", side |-> "None", placed |-> 0,
               live |-> TRUE, burns |-> 0, reserved |-> Zero, free |-> Zero]
    /\ trapped = FALSE /\ bounced = FALSE /\ late = FALSE /\ refused = FALSE

Move ==
    /\ ~Closed /\ tick' \in Ticks
    /\ UNCHANGED <<book, trapped, bounced, late, refused>>

Place ==
    /\ book.phase = "Open"
    /\ \E side \in {"Upper", "Lower"} :
        /\ Eligible(side, tick)
        /\ book' = [book EXCEPT !.phase = "Resting", !.side = side, !.placed = tick]
    /\ UNCHANGED <<tick, trapped, bounced, late, refused>>

Select ==
    /\ book.phase = "Resting" /\ Converted(book.side, tick)
    /\ book' = [book EXCEPT !.phase = "Selected"]
    /\ UNCHANGED <<tick, trapped, bounced, late, refused>>

Exit(reason) ==
    [book EXCEPT !.phase = reason, !.live = FALSE, !.burns = @ + 1,
       !.reserved = [i \in Tokens |-> IF Gross(tick)[i] > Fee THEN Gross(tick)[i] ELSE 0],
       !.free = [i \in Tokens |-> IF Gross(tick)[i] <= Fee THEN Gross(tick)[i] ELSE 0]]

Cancel(caller) ==
    /\ book.phase \in {"Resting", "Selected"}
    /\ LET allowed == caller = "Owner" /\ book.phase = "Resting"
       IN /\ book' = IF allowed THEN Exit("Canceled") ELSE book
          /\ refused' = (refused \/ ~allowed)
    /\ UNCHANGED <<tick, trapped, bounced, late>>

WorkerResult ==
    IF book.phase # "Selected" THEN book
    ELSE IF SkipFinalCheck \/ Converted(book.side, tick) THEN Exit("Filled")
    ELSE [book EXCEPT !.phase = "Resting"]

\* An observer records the trap. The pool keeps its entire old image,
\* including selection, for a watchdog retry in a later message.
Worker ==
    /\ book.phase = "Selected"
    /\ \E ok \in BOOLEAN :
         /\ ok \/ ~trapped
         /\ book' = Commit(book, WorkerResult, ok, TRUE)
         /\ trapped' = (trapped \/ ~ok)
         /\ bounced' = (bounced \/ (ok /\ WorkerResult.phase = "Resting" /\ book.side = "Upper" /\ tick = 179))
    /\ UNCHANGED <<tick, late, refused>>

\* Deliver a retired worker event after a reversal and owner cancellation.
LateWorker ==
    /\ bounced /\ book.phase = "Canceled" /\ ~late
    /\ late' = TRUE
    /\ book' = WorkerResult
    /\ UNCHANGED <<tick, trapped, bounced, refused>>

Next == \/ Move \/ Place \/ Select \/ Worker \/ LateWorker
        \/ (\E caller \in {"Owner", "Other"} : Cancel(caller))
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* A closed position freezes the exit tick. A trapped turn may neither
\* delete the position nor expose a spendable promised payment.
SafeOrderExit ==
    /\ (book.phase # "Open" => Eligible(book.side, book.placed))
    /\ (book.phase = "Filled" => Converted(book.side, tick))
    /\ book.live = (~Closed)
    /\ book.burns = (IF Closed THEN 1 ELSE 0)
    /\ \A i \in Tokens :
        LET owed == IF Closed THEN Gross(tick)[i] ELSE 0
        IN /\ book.reserved[i] + book.free[i] = owed
           /\ book.reserved[i] = (IF owed > Fee THEN owed ELSE 0)

NeverInterior == ~(book.phase = "Resting" /\ tick = Limit)
NeverLowerFill == ~(book.phase = "Filled" /\ book.side = "Lower" /\ tick = 59)
NeverRecoveredFill == ~(trapped /\ book.phase = "Filled" /\ book.side = "Upper" /\ tick = 180)
NeverBouncedCancel == ~(late /\ tick = 179 /\ book.phase = "Canceled" /\ book.free[1] = 1)
NeverRefused == ~(refused /\ book.live /\ book.phase = "Resting")
=========================================================================
