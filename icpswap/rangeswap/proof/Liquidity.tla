--------------------------- MODULE Liquidity ---------------------------
EXTENDS Integers, ICRules
CONSTANT BitmapByNet
VARIABLE s
vars == <<s>>

\* J9/J11, A5. One tick spacing per step. IDs 1 and 2 share [0,1).
\* ID 3 occupies [1,2). Each funded mint adds two liquidity units once.
Ids == 1..3
Ticks == 0..2
Owner(i) == IF i = 2 THEN "Bob" ELSE "Alice"
Lower(i) == IF i = 3 THEN 1 ELSE 0

Init ==
    s = [minted |-> {}, units |-> [i \in Ids |-> 0],
         burned |-> [actor \in {"Alice", "Bob"} |-> 0],
         gross |-> [t \in Ticks |-> 0], net |-> [t \in Ticks |-> 0],
         bitmap |-> {}, tick |-> 0, active |-> 0, last |-> "Initial"]

\* Update exactly two tick entries. The fault confuses balanced net with
\* zero gross and clears a boundary shared by adjacent live positions.
Change(i, delta, actor) ==
    LET a == Lower(i)
        b == a + 1
        g == [s.gross EXCEPT ![a] = @ + delta, ![b] = @ + delta]
        n == [s.net EXCEPT ![a] = @ + delta, ![b] = @ - delta]
        keep == {t \in {a,b} : IF BitmapByNet THEN n[t] # 0 ELSE g[t] > 0}
    IN [s EXCEPT
           !.minted = @ \cup {i},
           !.units[i] = @ + delta,
           !.burned[actor] = IF delta < 0 THEN @ - delta ELSE @,
           !.gross = g, !.net = n, !.bitmap = (@ \ {a,b}) \cup keep,
           !.active = IF s.tick = a THEN @ + delta ELSE @,
           !.last = IF delta > 0 THEN "Mint" ELSE "Burn"]

\* All index writes and the owner record share a local commit boundary.
Turn(image) == \E returns \in BOOLEAN : s' = Commit(s, image, returns, TRUE)
Mint(i) == i \notin s.minted /\ Turn(Change(i, 2, Owner(i)))
Burn(i, actor) ==
    \E amount \in 1..s.units[i] :
        IF actor = Owner(i) THEN Turn(Change(i, -amount, actor))
        ELSE Turn([s EXCEPT !.last = "Refused"])

Cross ==
    /\ 1 \in s.bitmap /\ s.active > 0
    /\ Turn([s EXCEPT !.tick = 1 - s.tick,
             !.active = IF s.tick = 0 THEN @ + s.net[1] ELSE @ - s.net[1],
             !.last = IF s.tick = 0 THEN "Right" ELSE "Left"])

Next == Cross \/ (\E i \in Ids : Mint(i) \/ (\E actor \in {"Alice", "Bob"} : Burn(i, actor)))
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Independently reconstruct the index from the remaining live IDs.
LeftL == s.units[1] + s.units[2]
RightL == s.units[3]
Removed(i) == (IF i \in s.minted THEN 2 ELSE 0) - s.units[i]
SafeLiquidity ==
    /\ s.units \in [Ids -> 0..2]
    /\ s.burned["Alice"] = Removed(1) + Removed(3)
    /\ s.burned["Bob"] = Removed(2)
    /\ s.gross[0] = LeftL /\ s.gross[1] = LeftL + RightL /\ s.gross[2] = RightL
    /\ s.net[0] = LeftL /\ s.net[1] = RightL - LeftL /\ s.net[2] = -RightL
    /\ s.bitmap = {t \in Ticks : s.gross[t] > 0}
    /\ s.active = (IF s.tick = 0 THEN LeftL ELSE RightL)

NeverBalancedCross == ~(s.last = "Right" /\ s.net[1] = 0 /\ 1 \in s.bitmap)
NeverPartialPair == ~(s.units[1] = 1 /\ s.units[2] = 1 /\ LeftL = RightL)
NeverClosedLeft == ~(s.last = "Left" /\ 1 \in s.minted /\ LeftL = 0 /\ RightL > 0)
NeverDeniedBurn == ~(s.last = "Refused" /\ s.active > 0)
========================================================================
