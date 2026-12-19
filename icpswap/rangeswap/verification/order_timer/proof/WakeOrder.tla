----------------------------- MODULE WakeOrder ------------------------------
EXTENDS Naturals
CONSTANT IgnoreTicket
VARIABLES activated, phase, converted, generation, queued, restart, reversed,
          halted, burns, stale, escaped
v == <<activated, phase, converted, generation, queued, restart, reversed,
       halted, burns, stale, escaped>>
Init == /\ activated \in BOOLEAN /\ phase = "Selected" /\ converted = TRUE
        /\ generation = 0 /\ queued = {} /\ restart = FALSE /\ reversed = FALSE
        /\ halted = FALSE /\ burns = 0 /\ stale = FALSE /\ escaped = FALSE
\* The first selection or a durable watchdog after a lost wake.
Begin == /\ activated /\ ~halted /\ phase \in {"Selected", "Executing"}
         /\ generation < 2 /\ generation' = generation + 1
         /\ queued' = queued \cup {generation'} /\ phase' = "Executing"
         /\ UNCHANGED <<activated, converted, restart, reversed, halted, burns, stale, escaped>>
\* KEEP loses the transient scheduler. A bound driver rediscovers the ticket.
Reopen == /\ ~restart /\ phase = "Executing" /\ restart' = TRUE
          /\ queued' = {} /\ UNCHANGED <<activated, phase, converted, generation,
                                        reversed, halted, burns, stale, escaped>>
Trade == /\ ~halted /\ phase \in {"Executing", "Selected", "Resting"}
         /\ converted' = ~converted
         /\ phase' = IF phase = "Resting" /\ converted' THEN "Selected" ELSE phase
         /\ UNCHANGED <<activated, generation, queued, restart, reversed, halted,
                        burns, stale, escaped>>
Deliver(g) ==
  /\ g \in queued /\ queued' = queued \ {g}
  /\ IF phase = "Executing" /\ ~halted /\ (IgnoreTicket \/ g = generation)
       THEN /\ phase' = IF converted THEN "Filled" ELSE "Resting"
            /\ burns' = IF converted THEN burns + 1 ELSE burns
            /\ stale' = (stale \/ g # generation)
            /\ reversed' = (reversed \/ ~converted)
       ELSE UNCHANGED <<phase, burns, stale, reversed>>
  /\ UNCHANGED <<activated, converted, generation, restart, halted, escaped>>
\* Withdrawal-only, disabled, retired, or worker history budget exhausted.
Stop == /\ ~halted /\ phase \in {"Selected", "Executing", "Resting"}
        /\ halted' = TRUE /\ phase' = "Released"
        /\ UNCHANGED <<activated, converted, generation, queued, restart, reversed, burns, stale, escaped>>
Exit == /\ halted /\ phase = "Released" /\ phase' = "Cancelled"
        /\ escaped' = TRUE /\ burns' = burns + 1
        /\ UNCHANGED <<activated, converted, generation, queued, restart, reversed, halted, stale>>
Next == Begin \/ Reopen \/ Trade \/ Stop \/ Exit \/ (\E g \in queued: Deliver(g)) \/ UNCHANGED v
Spec == Init /\ [][Next]_v
SafeWake == /\ burns <= 1 /\ ~stale /\ (generation > 0 => activated)
            /\ (phase = "Filled" => activated /\ converted /\ ~halted /\ burns = 1)
            /\ (escaped => halted /\ burns = 1)
            /\ (phase = "Resting" => reversed /\ burns = 0)
NeverRestored == ~(phase = "Filled" /\ restart /\ generation = 2)
NeverReversed == ~reversed
NeverReleased == ~(escaped /\ generation > 0)
NeverReordered == ~(phase = "Filled" /\ 1 \in queued)
=============================================================================
