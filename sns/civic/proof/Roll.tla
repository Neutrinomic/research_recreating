------------------------------- MODULE Roll -------------------------------
EXTENDS ICRules, ICClock, Sequences
CONSTANT ReadLive
VARIABLES clock, rows, fee, p, event, valid, raced
vars == <<clock, rows, fee, p, event, valid, raced>>

\* Three existing IDs, then one possible append. IDs are never reassigned.
\* A zero delay and positive unlock represent a dissolving neuron.
Neuron(stake, delay, unlock, since) ==
    [stake |-> stake, delay |-> delay, unlock |-> unlock, since |-> since]
Initial == <<Neuron(8,4,0,1), Neuron(8,0,4,0), Neuron(8,1,0,1)>>
t == Now(clock, "dao")
Period == 8
Min(a,b) == IF a < b THEN a ELSE b
Power(n, at) ==
    LET delay == IF n.unlock > at THEN n.unlock - at ELSE n.delay
        age == IF n.delay > 0 THEN Min(at - n.since, 2) ELSE 0
        base == n.stake + (n.stake * delay) \div 4
    IN IF delay < 2 THEN 0 ELSE base + (base * age) \div 8

\* A zero entry records a scanned but ineligible ID. Only positive entries
\* get ballots. Saved rows are a sparse overlay for the one active builder.
Empty == [i \in {} |-> 0]
BeforeWrite(b, i) ==
    IF b.cursor < i /\ i <= b.high /\ i \notin DOMAIN b.saved
    THEN [b EXCEPT !.saved = (i :> rows[i]) @@ @]
    ELSE b

Init ==
    /\ clock = Start({"dao"}, 2) /\ rows = Initial /\ fee = 0
    /\ p = [phase |-> "Idle", high |-> 0, at |-> 0, cursor |-> 0,
            saved |-> Empty, roll |-> <<>>, total |-> 0, yes |-> 0,
            opened |-> 0, deadline |-> 0]
    /\ event = "Init" /\ valid = TRUE /\ raced = FALSE

\* Successful authenticated submission. Freeze time and high-water mark
\* before taking one unit from the proposer's available stake in this turn.
Submit ==
    /\ p.phase = "Idle"
    /\ p' = BeforeWrite([p EXCEPT !.phase = "Building", !.high = Len(rows), !.at = t], 1)
    /\ rows' = [rows EXCEPT ![1].stake = @ - 1] /\ fee' = 1
    /\ event' = "Submitted" /\ UNCHANGED <<clock, valid, raced>>

Tick ==
    /\ p.phase # "Idle" /\ t < 4
    /\ clock' = Advance(clock, "dao", t + 1)
    /\ UNCHANGED <<rows, fee, p, event, valid, raced>>

\* Representative authorized writes, including two changes to the same ID.
\* Disbursement here is the local effect of a confirmed withdrawal.
Update(i,n) ==
    /\ p.phase # "Idle"
    /\ p' = BeforeWrite(p,i)
    /\ rows' = [rows EXCEPT ![i] = n]
    /\ UNCHANGED <<clock, fee, event, valid, raced>>
Disburse == t = 4 /\ rows[2].stake > 0 /\ Update(2, Neuron(0,0,0,0))
Extend == rows[3].delay < 3 /\ Update(3, [rows[3] EXCEPT !.delay = @ + 1])
Join ==
    /\ p.phase # "Idle" /\ Len(rows) = 3
    /\ rows' = Append(rows, Neuron(16,4,0,t))
    /\ UNCHANGED <<clock, fee, p, event, valid, raced>>

\* Up to two rows per turn. Fault reads a live non-proposer row instead
\* of the first image retained by a concurrent write.
Scan(b) ==
    LET i == b.cursor + 1
        n == IF i \in DOMAIN b.saved /\ ~(ReadLive /\ i # 1)
             THEN b.saved[i] ELSE rows[i]
        w == Power(n,b.at)
    IN [b EXCEPT !.roll = Append(@,w), !.total = @ + w, !.cursor = i,
                 !.saved = [k \in DOMAIN b.saved \ {i} |-> b.saved[k]]]
Page ==
    LET first == Scan(p)
        last == IF first.cursor < first.high THEN Scan(first) ELSE first
    IN IF last.cursor = last.high
       THEN [last EXCEPT !.phase = "Open", !.yes = last.roll[1],
                          !.opened = t, !.deadline = t + Period]
       ELSE last

\* event, valid and raced are external observations. Returning a stale cursor or
\* trapping must preserve all writes including the previously saved images.
Continue(cursor) ==
    /\ p.phase # "Idle"
    /\ UNCHANGED <<clock, rows, fee>>
    /\ IF cursor # p.cursor \/ p.phase # "Building"
       THEN /\ p' = p /\ event' = "Stale" /\ valid' = (valid /\ p' = p)
            /\ UNCHANGED raced
       ELSE \E returns \in BOOLEAN :
          /\ p' = Commit(p,Page,returns,TRUE)
          /\ event' = IF ~returns THEN "Trap"
                      ELSE IF event = "Trap" THEN "Retried" ELSE "Advanced"
          /\ raced' = (raced \/ (returns /\ p.cursor = 0 /\ Len(rows) = 4
                           /\ rows[2].stake = 0 /\ rows[3].delay = 3))
          /\ valid' = (valid /\ IF returns THEN
                          p'.cursor = Min(p.cursor + 2, p.high)
                          /\ (p'.phase = "Open" => p'.opened = t)
                       ELSE p' = p)

Next == Submit \/ Tick \/ Join \/ Disburse \/ Extend
        \/ (\E cursor \in {0,2} : Continue(cursor))
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Independent oracle from the pre-fee table at t=2. Proposer 1 has
\* 8 + 8 + 2 power, 2 has 8 + 4, and 3 fails the remaining-delay test.
Expected == <<18,12,0>>
RollSafe ==
    /\ valid /\ fee + rows[1].stake = 8
    /\ (p.phase # "Idle" => p.high = 3 /\ p.at = 2 /\ fee = 1)
    /\ p.cursor \in {0,2,3} /\ p.cursor <= p.high
    /\ p.roll = SubSeq(Expected,1,p.cursor)
    /\ p.total = (IF p.cursor = 0 THEN 0 ELSE 30)
    /\ DOMAIN p.saved \subseteq (p.cursor + 1)..p.high
    /\ (p.phase = "Open" <=> p.cursor = 3)
    /\ IF p.phase = "Open"
       THEN p.yes = 18 /\ p.at <= p.opened /\ p.opened <= t /\ p.deadline = p.opened + Period
       ELSE p.yes = 0 /\ p.opened = 0 /\ p.deadline = 0

NeverPublished == ~(p.phase = "Open" /\ p.opened > p.at)
NeverRetried == ~(p.phase = "Open" /\ event = "Retried")
NeverStale == ~(event = "Stale" /\ p.phase = "Building" /\ p.cursor = 2)
NeverChanged == ~(raced /\ p.phase = "Open" /\ event = "Retried")
=============================================================================
