--------------------------- MODULE OrderRefresh ---------------------------
EXTENDS Naturals
CONSTANT FailOnRefresh, AcceptStale
VARIABLE x
v == <<x>>

(* One upper range is converted at 180. The first worker is already
   executing. Each action models one committed IC message. Distinct
   policy epochs can revoke a ticket before the next message runs. *)
Live == x.phase \in {"Resting", "Selected", "Executing"}
Running == x.mode = "Open" /\ ~x.blocked
Init ==
    x = [phase |-> "Executing", tick |-> 180, owner |-> "Alice",
         mode |-> "Open", blocked |-> FALSE, epoch |-> 1,
         issued |-> 1, ticket |-> 1, stale |-> FALSE, burns |-> 0,
         failed |-> FALSE, changed |-> FALSE, bounced |-> FALSE,
         everBlocked |-> FALSE, stopped |-> FALSE, exited |-> FALSE]

(* Changes to fees, other users and the receiver do not close an order.
   A blocked owner must be removed from selection until unblocked.
   In withdrawal mode there is no dispatch, and owner exits remain open. *)
Revoke(mode, block, metadata) ==
    /\ Live /\ x.epoch < 3
    /\ LET phase == CASE mode = "Disabled" -> "Disabled"
                        [] FailOnRefresh /\ x.phase = "Executing" -> "Failed"
                        [] block -> "Resting"
                        [] x.phase = "Selected" \/ x.tick = 180 -> "Selected"
                        [] OTHER -> "Resting"
       IN x' = [x EXCEPT !.phase = phase, !.ticket = 0, !.mode = mode,
                         !.blocked = block, !.epoch = @ + 1,
                         !.changed = @ \/ metadata,
                         !.everBlocked = @ \/ block, !.stopped = @ \/ mode = "Exit",
                         !.bounced = @ \/ (x.phase = "Executing" /\ x.tick = 179 /\ phase = "Resting")]
Move ==
    /\ Live /\ x.mode = "Open"
    /\ LET tick == IF x.tick = 180 THEN 179 ELSE 180
       IN x' = [x EXCEPT !.tick = tick,
                    !.phase = IF @ = "Resting" /\ tick = 180 /\ ~x.blocked THEN "Selected" ELSE @]
Begin ==
    /\ x.phase = "Selected" /\ Running /\ x.issued < 3
    /\ x' = [x EXCEPT !.phase = "Executing", !.issued = @ + 1, !.ticket = x.issued + 1]
Deliver(g) ==
    /\ x.phase = "Executing" /\ Running /\ (AcceptStale \/ g = x.ticket)
    /\ x' = [x EXCEPT !.phase = IF x.tick = 180 THEN "Filled" ELSE "Resting",
                     !.stale = g # x.ticket, !.ticket = 0,
                     !.burns = IF x.tick = 180 THEN 1 ELSE 0,
                     !.bounced = @ \/ x.tick = 179]
WatchdogExhausted ==
    /\ x.phase = "Executing"
    /\ x' = [x EXCEPT !.phase = "Failed", !.failed = TRUE, !.ticket = 0]
Cancel(who) ==
    /\ Live /\ who = x.owner /\ ~x.blocked /\ (x.mode = "Exit" \/ x.phase = "Resting")
    /\ x' = [x EXCEPT !.phase = "Canceled", !.burns = @ + 1, !.ticket = 0,
                     !.exited = x.mode = "Exit"]
Next ==
    \/ Revoke(x.mode, x.blocked, TRUE)
    \/ Revoke(x.mode, ~x.blocked, FALSE)
    \/ Revoke(IF x.mode = "Open" THEN "Exit" ELSE "Open", x.blocked, FALSE)
    \/ Revoke("Disabled", x.blocked, FALSE)
    \/ Move \/ Begin \/ WatchdogExhausted
    \/ (\E g \in 1..x.issued : Deliver(g))
    \/ (\E who \in {"Alice", "Bob"} : Cancel(who))
    \/ UNCHANGED v
Spec == Init /\ [][Next]_v
SafeRefresh ==
    /\ ~x.stale /\ x.burns <= 1 /\ (x.phase = "Failed" <=> x.failed)
    /\ (x.phase = "Executing" <=> x.ticket # 0)
    /\ (x.phase = "Executing" => Running /\ x.issued = x.ticket)
    /\ (x.phase = "Filled" => Running /\ x.tick = 180 /\ x.burns = 1)
    /\ (Live /\ x.blocked => x.phase = "Resting")
    /\ (Live /\ Running /\ x.tick = 180 => x.phase # "Resting")
    /\ (x.phase = "Disabled" => x.burns = 0 /\ x.ticket = 0)

NeverRefreshedFill == ~(x.changed /\ x.issued >= 2 /\ x.phase = "Filled")
NeverUnblockedFill == ~(x.everBlocked /\ x.phase = "Filled")
NeverReopenedFill == ~(x.stopped /\ x.phase = "Filled")
NeverBouncedCancel == ~(x.changed /\ x.bounced /\ x.phase = "Canceled")
NeverExit == ~x.exited
NeverTimeout == ~(x.changed /\ x.failed)
NeverDisabled == ~(x.phase = "Disabled")
==========================================================================
