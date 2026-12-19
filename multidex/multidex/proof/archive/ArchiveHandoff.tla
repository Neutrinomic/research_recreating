------------------------ MODULE ArchiveHandoff ------------------------
EXTENDS Naturals, Sequences
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES queue, captured, cursor, capacity, sealed, active, phase, batch, reply, note
vars == <<queue, captured, cursor, capacity, sealed, active, phase, batch, reply, note>>

\* Sequence numbers are absolute. Each row carries the identity of its
\* predecessor as a symbolic link. The last row may arrive during an await.
Source == <<[seq |-> 100, prev |-> "anchor", id |-> "fill"],
            [seq |-> 101, prev |-> "fill", id |-> "fee"],
            [seq |-> 102, prev |-> "fee", id |-> "exit"]>>
Tape == sealed \o active
NextSeq(rows) == 100 + Len(rows)
Target == [season |-> 1, epoch |-> 4, segment |-> IF sealed = <<>> THEN 1 ELSE 2]
Result(kind, target, n) == [kind |-> kind, target |-> target, next |-> n]
None == Result("none", Target, 0)

Init ==
    /\ queue = SubSeq(Source, 1, 2) /\ captured = 102 /\ cursor = 100
    /\ capacity \in {1, 2, 3} /\ sealed = <<>> /\ active = <<>>
    /\ phase = "idle" /\ batch = <<>> /\ reply = None /\ note = "start"
Capture ==
    /\ phase # "idle" /\ captured = 102 /\ captured' = 103
    /\ queue' = Append(queue, Source[3])
    /\ UNCHANGED <<cursor, capacity, sealed, active, phase, batch, reply, note>>
Send ==
    /\ phase = "idle" /\ queue # <<>>
    /\ batch' = IF Len(queue) > 2 THEN SubSeq(queue, 1, 2) ELSE queue
    /\ phase' = "sent"
    /\ UNCHANGED <<queue, captured, cursor, capacity, sealed, active, reply, note>>

\* An earlier attempt may already have stored a prefix. A successor
\* checks its first row against the sealed predecessor's final identity.
Put(rows, e) ==
    LET tail == sealed \o rows
        prev == IF tail = <<>> THEN "anchor" ELSE tail[Len(tail)].id
    IN IF (sealed # <<>> \/ Len(rows) < capacity)
          /\ e.seq = NextSeq(tail) /\ e.prev = prev THEN Append(rows, e) ELSE rows
Store(rows) ==
    LET first == Put(active, rows[1])
    IN IF Len(rows) = 2 THEN Put(first, rows[2]) ELSE first

\* The archive and the exchange take separate turns. A normal error can
\* retain one stored row. A trap rolls the whole archive turn back.
Peer ==
    /\ phase = "sent" /\ phase' = "reply"
    /\ \E k \in {"ok", "error", "trap", "overshoot", "stale"} :
        /\ k = "error" => Len(batch) = 2 /\ Tape = <<>> /\ capacity = 3
        /\ k = "overshoot" => capacity = 3 /\ captured > cursor + Len(batch)
        /\ LET rows == IF k = "error" THEN <<batch[1]>> ELSE batch
               posted == IC!Commit(active, Store(rows), k \notin {"trap", "stale"}, TRUE)
               endSeq == NextSeq(sealed \o posted)
           IN /\ active' = posted
              /\ reply' = CASE k = "overshoot" -> Result("ok", Target, endSeq + 1)
                            [] k = "stale" -> Result("ok", [Target EXCEPT !.epoch = 3],
                                                      cursor + Len(batch))
                            [] k = "ok" /\ endSeq < cursor + Len(batch) ->
                                Result("full", Target, endSeq)
                            [] OTHER -> Result(k, Target, endSeq)
    /\ UNCHANGED <<queue, captured, cursor, capacity, sealed, batch, note>>

\* Only the saved batch can be acknowledged. Neither receiving a reply
\* nor closing a transport lane is sufficient evidence on its own.
Return ==
    /\ phase = "reply" /\ phase' = "idle" /\ batch' = <<>> /\ reply' = None
    /\ \E lost \in BOOLEAN :
        LET limit == cursor + Len(IF Fault = "queue" THEN queue ELSE batch)
            matching == reply.target = Target
                        \/ (Fault = "stale" /\ reply.next <= NextSeq(Tape))
            fullHere == reply.kind = "full" /\ reply.next = cursor
            valid == ~lost /\ reply.kind \in {"ok", "full"} /\ matching
                     /\ (cursor < reply.next \/ (fullHere /\ Fault # "stall"))
                     /\ reply.next <= limit
            ignore == lost \/ reply.target # Target \/ reply.kind \in {"error", "trap"}
                      \/ reply.next > cursor + Len(batch) \/ reply.next < cursor
            roll == valid /\ reply.kind = "full"
        IN /\ cursor' = IF valid THEN reply.next ELSE cursor
           /\ queue' = IF valid THEN SubSeq(queue, reply.next - cursor + 1, Len(queue))
                                 ELSE queue
           /\ sealed' = IF roll THEN sealed \o active ELSE sealed
           /\ active' = IF roll THEN <<>> ELSE active
           /\ note' = IF ignore /\ <<cursor', queue', sealed', active'>> #
                                   <<cursor, queue, sealed, active>> THEN "badFrame"
                      ELSE IF ~ignore /\ fullHere THEN
                          IF cursor' = cursor /\ queue' = queue /\ sealed' = Tape /\ active' = <<>>
                          THEN "exactRoll" ELSE "blocked"
                      ELSE IF lost THEN CASE reply.kind = "full" -> "missedFull"
                                    [] reply.kind = "ok" /\ reply.target = Target
                                       /\ reply.next <= cursor + Len(batch) -> "missed"
                                    [] OTHER -> "unknown"
                      ELSE CASE reply.target # Target -> "old"
                             [] reply.next > cursor + Len(batch) -> "beyond"
                             [] roll /\ note = "missedFull" -> "rolledAfterLoss"
                             [] valid /\ note = "missed" -> "recovered"
                             [] valid /\ note = "error" -> "retried"
                             [] OTHER -> reply.kind
    /\ UNCHANGED <<captured, capacity>>
Rest == /\ phase = "idle" /\ queue = <<>> /\ UNCHANGED vars
Next == Capture \/ Send \/ Peer \/ Return \/ Rest

\* Compare both owners with the original capture stream independently
\* of Put, receipt validation and the sender's batch slicing logic.
ExactArchive ==
    /\ note \notin {"badFrame", "blocked"}
    /\ 100 <= cursor /\ cursor <= 100 + Len(Tape) /\ 100 + Len(Tape) <= captured
    /\ Tape = SubSeq(Source, 1, Len(Tape))
    /\ IF sealed = <<>> THEN Len(active) <= capacity ELSE Len(sealed) = capacity
    /\ Len(queue) = captured - cursor
    /\ \A i \in DOMAIN queue : queue[i] = Source[cursor - 100 + i]
    /\ phase = "idle" \/ batch = SubSeq(queue, 1, Len(batch))

Drained == cursor = 103 /\ queue = <<>> /\ Tape = Source
NeverRoll == ~(Drained /\ Len(sealed) = 1 /\ Len(active) = 2)
NeverLostFull == ~(note = "rolledAfterLoss" /\ cursor = 101 /\ Len(sealed) = 1)
NeverRetried == ~(note = "retried" /\ cursor = 102 /\ Len(Tape) = 2)
NeverRecovered == ~(note = "recovered" /\ cursor = 102 /\ Len(Tape) = 2)
NeverOvershoot == ~(note = "beyond" /\ cursor = 100 /\ Len(queue) = 3 /\ Len(Tape) = 2)
NeverOldDurable == ~(note = "old" /\ cursor = 100 /\ Len(Tape) = 2)
NeverExactRoll == ~(Drained /\ Len(sealed) = 2 /\ Len(active) = 1)
NeverStale == ~(note = "old" /\ cursor = 100 /\ Tape = <<>>)
NeverTrap == ~(note = "trap" /\ cursor = 100 /\ Tape = <<>>)
=======================================================================
