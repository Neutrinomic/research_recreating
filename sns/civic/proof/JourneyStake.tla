---------------------------- MODULE JourneyStake ----------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES book, event
vars == <<book, event>>

\* An inactive owner has 9 of the required 10 CIV. Once active, deposit
\* 11 more, credit one, and exit leaving 10 for rejoining on the same seat.
\* The final one-unit deposit must be creditable in the new generation.
Init ==
    /\ book = [vault |-> 9, stake |-> 0, seats |-> 0, paid |-> FALSE, refused |-> FALSE,
               read |-> "Idle", mode |-> "Inactive", quote |-> "None"]
    /\ event = "Initial"

Done(s) == s.paid /\ s.seats = 1 /\ s.stake = 11 /\ s.vault = 11
           /\ s.mode = "Locked" /\ s.read = "Idle" /\ s.quote = "None"
Refunded(s) == s.mode = "Refunded" /\ s.vault = 0 /\ s.stake = 0 /\ s.read = "Idle"
Choice(s) == s.mode = "Inactive" /\ s.read \in {"Idle", "Expired", "Stalled"}

\* A stalled read must reach the 300-second timeout before the owner can
\* replace it. A payment never expires. A balance of 9 or 10 CIV always
\* exceeds the ledger fee. Gross debits include the ledger transfer fee.
Read(s, goal) ==
    CASE s.read = "Stalled" -> [s EXCEPT !.read = "Expired"]
      [] s.read = "Claim" ->
            IC!Commit(s, [s EXCEPT !.read = "Idle", !.stake = s.vault,
                                   !.seats = IF @ = 0 THEN 1 ELSE @,
                                   !.mode = "Locked"], s.vault >= 10, TRUE)
      [] s.read = "Refund" ->
            IC!Commit(s, [s EXCEPT !.read = "Idle", !.mode = "Refunding"], s.vault > 0, TRUE)
      [] goal = "Claim" /\ s.vault < 10 -> [s EXCEPT !.vault = 10]
      [] OTHER -> IC!Commit(s, [s EXCEPT !.read = goal],
                            s.read = "Idle" \/ Fault # "NoReplacement", TRUE)

\* One step along the recovery route. "Paying" assumes the owner has
\* dissolved and waited to maturity. A receipt settles only that payout.
Retry(s, goal) ==
    CASE s.mode = "Inactive" -> Read(s, goal)
      [] s.mode = "Refunding" -> [s EXCEPT !.mode = "Refunded", !.vault = 0]
      [] s.mode = "Paying" ->
            [s EXCEPT !.mode = "Inactive", !.paid = TRUE, !.stake = 0,
                      !.vault = @ - s.stake]
      [] s.mode \in {"Held", "Dissolving"} -> [s EXCEPT !.mode = "Locked"]
      [] s.stake = 10 ->
            CASE s.vault = s.stake -> [s EXCEPT !.vault = @ + (IF s.paid THEN 1 ELSE 11)]
              [] s.quote = "None" -> [s EXCEPT !.quote = "Fresh"]
              [] s.quote = "Stale" -> [s EXCEPT !.quote = "None"]
              [] OTHER -> IC!Commit(s, [s EXCEPT !.quote = "None", !.stake = @ + 1],
                                    s.mode = "Locked" /\ s.vault >= s.stake + 1, TRUE)
      [] s.stake = 11 /\ ~s.paid -> [s EXCEPT !.mode = "Paying"]
      [] OTHER -> s

\* Delays, failures and interfering edits may recur before any step.
\* Returning a stale quote after relocking cannot credit the old request.
Disturb ==
    \/ /\ book.mode = "Inactive" /\ book.vault < 10 /\ book.read = "Idle"
       /\ UNCHANGED book /\ event' = "Low"
    \/ /\ book.read \in {"Claim", "Refund"}
       /\ \/ /\ book' = [book EXCEPT !.read = "Stalled"] /\ event' = "Delayed"
          \/ /\ book' = [book EXCEPT !.read = "Idle", !.refused = @ \/ (book.paid /\ book.read = "Claim")]
             /\ event' = "Unavailable"
    \/ /\ book.stake = 10 /\ book.mode = "Locked"
       /\ \E mode \in {"Held", "Dissolving"} :
           /\ book' = [book EXCEPT !.mode = mode,
                       !.quote = IF mode = "Dissolving" /\ @ = "Fresh" THEN "Stale" ELSE @]
           /\ event' = mode
    \/ /\ book.quote # "None"
       /\ book' = [book EXCEPT !.quote = "None"]
       /\ event' = IF book.mode = "Held" THEN "RefusedHeld" ELSE "ReadFailed"

Next ==
    \/ Disturb
    \/ /\ \E goal \in {"Claim", "Refund"} : book' = Retry(book, goal)
       /\ event' = CASE book.read = "Expired" -> "Replaced"
                     [] book.quote = "Stale" /\ book'.quote = "None" -> "Discarded"
                     [] OTHER -> "Advanced"
    \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Check a constructive continuation from EVERY reachable prefix, including
\* failures during rejoin. Before a read commits, also check the owner's
\* independent choice to recover the existing deposit without staking.
RECURSIVE Recover(_, _, _)
Recover(s, goal, n) ==
    IF n = 0 \/ Done(s) \/ Refunded(s) THEN s ELSE Recover(Retry(s,goal), goal, n - 1)
StakeCanResume ==
    /\ book.stake <= book.vault
    /\ IF book.read = "Refund" \/ book.mode \in {"Refunding", "Refunded"}
       THEN Refunded(Recover(book,"Refund",3))
       ELSE Done(Recover(book,"Claim",16))
    /\ Choice(book) => Refunded(Recover(book,"Refund",4))

NeverLow == event # "Low"
NeverReplaced == ~(event = "Replaced" /\ book.paid /\ book.read = "Claim")
NeverHeld == event # "RefusedHeld"
NeverStale == event # "Discarded"
NeverRejoined == ~(Done(book) /\ book.refused)
NeverRefunded == ~(Refunded(book) /\ book.refused)
=============================================================================
