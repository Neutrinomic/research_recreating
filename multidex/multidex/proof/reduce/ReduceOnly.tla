--------------------------- MODULE ReduceOnly ------------------------------
EXTENDS Integers, Sequences
IC == INSTANCE ICRules
R == INSTANCE Rechain
CONSTANT Fault
VARIABLES origin, chain, note
vars == <<origin, chain, note>>

\* One owner, one pool and market. A signed lot is exposure, not cash.
\* The ordinary queue is full. A protective slot follows a single intent
\* from acceptance through one retry or a resting limit and its later hits.
Owners == <<"pool">>
Start(n) ==
    [pool |-> [net |-> n, episode |-> 1, ordinary |-> 32,
               mode |-> "idle", slot |-> 0, target |-> 0, side |-> 0,
               left |-> 0, filled |-> 0, cancelled |-> 0]]
P == chain.memory.pool
Pending == P.mode \in {"staged", "retry", "resting"}
Init ==
    /\ origin \in {-2, 2}
    /\ chain = R!Start(Start(origin)) /\ note = "idle"

Min(a, b) == IF a < b THEN a ELSE b
Abs(a) == IF a < 0 THEN -a ELSE a
Admit(m) ==
    IF m.slot > 0 THEN R!Refuse("occupied")
    ELSE IF Fault = "shared" /\ m.ordinary >= 32 THEN R!Refuse("saturated")
    ELSE R!Accept([m EXCEPT !.mode = "staged", !.slot = 1, !.target = m.episode,
                     !.side = IF m.net > 0 THEN -1 ELSE 1, !.left = Abs(m.net)])

\* Re-check eligibility against current exposure before each slice, before
\* re-staging and before resting. Cancel any excess rather than carrying it.
Service(m, a) ==
    LET matches == m.target = m.episode \/ (Fault = "episode" /\ a.op = "hit")
        live == IF matches /\ m.side * m.net < 0 THEN Abs(m.net) ELSE 0
        cap == IF Fault = "size" /\ live > 0 /\ a.lots >= m.left
               THEN m.left ELSE Min(m.left, live)
        qty == Min(cap, a.lots)
        remaining == cap - qty
        mode == IF remaining = 0 THEN "done"
                ELSE IF a.op = "hit" THEN m.mode ELSE a.op
    IN R!Accept([m EXCEPT !.net = @ + m.side * qty, !.filled = @ + qty,
                   !.left = remaining, !.cancelled = @ + (m.left - cap),
                   !.mode = mode, !.slot = IF remaining = 0 THEN 0 ELSE 1])

\* Independent changes represent other orders in the same market or a
\* forced flatten. Their financing and eligibility are outside this model.
Reduce(owner, m, a) ==
    CASE a.op = "close" -> Admit(m)
      [] a.op = "entry" -> IF m.ordinary >= 32 THEN R!Refuse("full")
                            ELSE R!Accept([m EXCEPT !.ordinary = @ + 1])
      [] a.op = "shrink" -> R!Accept([m EXCEPT !.net = @ \div 2])
      [] a.op = "flat" -> R!Accept([m EXCEPT !.net = 0])
      [] a.op = "open" -> R!Accept([m EXCEPT !.episode = @ + 1, !.net = a.lots])
      [] OTHER -> Service(m, a)

\* Independent oracle for the small signed domain. Compare quantities,
\* side, position and slot to a table of valid pre-turn exposures. This
\* also detects a reducer that simply declines all eligible closes.
Expected(a, n) ==
    CASE a.op = "close" ->
           n = [P EXCEPT !.slot = 1, !.mode = "staged", !.side = IF origin = -2 THEN 1 ELSE -1,
                         !.target = 1, !.left = 2]
      [] a.op = "flat" -> n = [P EXCEPT !.net = 0]
      [] a.op = "shrink" -> n = [P EXCEPT !.net = IF origin = 2 THEN 1 ELSE -1]
      [] a.op = "open" -> n = [P EXCEPT !.episode = 2, !.net = a.lots]
      [] OTHER ->
           LET possible == CASE P.episode # 1 \/ P.net = 0 -> 0
                             [] P.net = origin -> 2
                             [] OTHER -> 1
               taken == IF a.op # "hit" \/ possible = 0 THEN 0
                        ELSE IF possible = 1 \/ a.lots = 1 THEN 1 ELSE 2
               nextNet == IF origin = 2 THEN P.net - taken ELSE P.net + taken
               open == possible - taken
               phase == IF open = 0 THEN "done"
                        ELSE IF a.op = "hit" THEN P.mode ELSE a.op
           IN n = [P EXCEPT !.net = nextNet, !.mode = phase,
                             !.filled = @ + taken, !.left = open,
                             !.cancelled = 2 - (P.filled + possible),
                             !.slot = IF open > 0 THEN 1 ELSE 0]

Turn(op, lots, trap) ==
    LET a == [op |-> op, lots |-> lots]
        result == R!Dispatch(chain, Owners, a, Reduce, TRUE, FALSE)
        after == IC!Commit(chain, result.state, ~trap, TRUE)
        refused == op = "entry" \/ (op = "close" /\ Pending)
        correct == IF trap THEN result.kind = "commit" /\ after = chain
                   ELSE IF refused THEN result.kind = "refusal" /\ after = chain
                   ELSE result.kind = "commit" /\ Expected(a, after.memory.pool)
                        /\ after.history = Append(chain.history, a)
    IN /\ chain' = after
       /\ note' = CASE ~correct -> "wrong"
                     [] trap -> "rollback"
                     [] refused -> result.reason
                     [] OTHER -> op
       /\ UNCHANGED origin

Close == P.mode # "done" /\ Turn("close", 0, FALSE)
OrdinaryEntry == Turn("entry", 0, FALSE)
EarlierFill == Pending /\ P.episode = 1 /\ P.net = origin /\ Turn("shrink", 0, FALSE)
Flatten == Pending /\ P.episode = 1 /\ P.net # 0 /\ Turn("flat", 0, FALSE)
Reopen == Pending /\ P.episode = 1 /\ P.net = 0 /\ \E n \in {-2,2} : Turn("open", n, FALSE)
Rest == P.mode = "staged" /\ Turn("resting", 0, FALSE)
Retry == P.mode = "staged" /\ Turn("retry", 0, FALSE)
Match == Pending /\ \E lots \in {1, 2}, trap \in BOOLEAN : Turn("hit", lots, trap)
Next == Close \/ OrdinaryEntry \/ EarlierFill \/ Flatten \/ Reopen \/ Rest \/ Retry \/ Match
Spec == Init /\ [][Next]_vars

ProtectiveClose ==
    /\ note # "wrong" /\ P.ordinary = 32
    /\ P.slot = (IF Pending THEN 1 ELSE 0)
    /\ P.net \in -2..2 /\ P.left \in 0..2 /\ P.filled \in 0..2 /\ P.cancelled \in 0..2
    /\ P.left + P.filled + P.cancelled = (IF P.mode = "idle" THEN 0 ELSE 2)
    /\ Pending = (P.left > 0)
    /\ P.episode = 1 => P.net * origin >= 0
    /\ P.mode # "idle" => P.target = 1 /\ P.side * origin = -2
    /\ R!Replays(Start(origin), Owners, Reduce, chain)

\* Constrain actions on the way to a witness, not just its end balance.
H == chain.history
NeverAtCapacity == ~(note = "close" /\ P.mode = "staged" /\ P.ordinary = 32)
NeverSecondClose == ~(note = "occupied" /\ P.slot = 1 /\ P.mode = "retry")
NeverOrdinaryRefusal == ~(note = "full" /\ P.mode = "idle" /\ P.slot = 0)
NeverLongCut == ~(origin = 2 /\ Len(H) = 3 /\ H[2].op = "shrink" /\ H[3].lots = 2
                   /\ P.net = 0 /\ P.filled = 1 /\ P.cancelled = 1)
NeverShortMaker == ~(origin = -2 /\ Len(H) = 4 /\ H[2].op = "resting"
                     /\ H[3].op = "shrink" /\ H[4].lots = 2
                     /\ P.net = 0 /\ P.filled = 1 /\ P.cancelled = 1)
NeverAfterFlat == ~(Len(H) = 3 /\ H[2].op = "flat" /\ H[3].op = "hit"
                    /\ P.net = 0 /\ P.filled = 0 /\ P.cancelled = 2)
NeverNewEpisode == ~(Len(H) = 5 /\ H[2].op = "retry" /\ H[3].op = "flat"
                    /\ H[4].op = "open" /\ H[5].op = "hit" /\ P.net = origin
                    /\ P.episode = 2 /\ P.filled = 0 /\ P.cancelled = 2)
NeverRetryCut == ~(Len(H) = 3 /\ H[2].op = "shrink" /\ H[3].op = "retry"
                   /\ P.left = 1 /\ P.filled = 0 /\ P.cancelled = 1 /\ P.slot = 1)
NeverPartialEpisode == ~(Len(H) = 5 /\ H[2].op = "hit" /\ H[3].op = "flat"
                    /\ H[4].op = "open" /\ H[5].op = "hit" /\ P.net = origin
                    /\ P.episode = 2 /\ P.filled = 1 /\ P.cancelled = 1)
NeverSplit == ~(Len(H) = 3 /\ H[2].lots = 1 /\ H[3].lots = 2
                /\ P.filled = 2 /\ P.net = 0 /\ P.slot = 0)
NeverTrap == ~(note = "rollback" /\ Len(H) = 2 /\ H[2].op = "hit"
               /\ P.filled = 1 /\ P.left = 1 /\ P.slot = 1)
==============================================================================
