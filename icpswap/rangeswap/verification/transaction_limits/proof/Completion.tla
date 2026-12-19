----------------------------- MODULE Completion -----------------------------
EXTENDS Naturals, FiniteSets, Sequences
CONSTANT Fault
VARIABLE x
v == <<x>>

(* Slots 1..Old denote physical slots 0..Old-1. Sequence numbers start at 1.
   The first Old slots are already admitted. The last may appear at any
   point after KEEP. A blocked or disputed payment can remain pending forever.
   The ordered 'tail' and acknowledged set are independent reference state. *)
Old == 2
Cap == 3
Slots == 1..Cap
Legacy == 1..Old
Initials == SUBSET Legacy
Init ==
    \E settled \in Initials :
        x = [base |-> settled, scanned |-> 0, indexed |-> 0, size |-> Old,
             completed |-> Cardinality(settled), tail |-> <<>>,
             late |-> {}, slot |-> [i \in Slots |-> 0],
             pending |-> {}, acknowledged |-> {}, removed |-> 0, journal |-> 0,
             last |-> "init"]

Cut == Cardinality(x.base)
Finished == x.base \cup {x.tail[i] : i \in 1..Len(x.tail)}
Visible == IF x.scanned = Old \/ (Fault = "early" /\ x.scanned > 0) THEN x.completed ELSE x.indexed
Filled == (1..x.indexed) \cup ((Cut+1)..x.completed)
Ready == {i \in x.pending : i <= Visible}
Oldest == IF Ready = {} THEN 0 ELSE CHOOSE i \in Ready : \A j \in Ready : i <= j

(* One-slot scans overapproximate interleavings within a bounded batch.
   A scan materializes cut-time terminal rows in ascending physical order.
   A row closed since KEEP already occupies its immutable suffix position. *)
Scan ==
    /\ x.scanned < Old
    /\ LET s == x.scanned + 1
           keep == s \in Finished /\ (s \notin x.late \/ Fault = "double")
           index == x.indexed + 1
       IN x' = [x EXCEPT
             !.scanned = s,
             !.indexed = IF keep THEN index ELSE @,
             !.late = IF Fault = "leak" THEN @ ELSE @ \ {s},
             !.slot = IF keep THEN [@ EXCEPT ![index] = s] ELSE @,
             !.pending = IF keep THEN @ \cup {index} ELSE @,
             !.last = IF s \in x.late THEN "skipped" ELSE "scanned"]

Admit ==
    /\ x.size < Cap
    /\ x' = [x EXCEPT !.size = @ + 1, !.last = "admit"]
Close(s) ==
    /\ s \in (1..x.size) \ Finished
    /\ LET pos == IF Fault = "reserve" THEN x.indexed+1 ELSE x.completed+1
           mark == s \in ((x.scanned+1)..Old) /\ Fault # "miss"
       IN x' = [x EXCEPT !.completed = @+1, !.tail = Append(@,s),
             !.late = IF mark THEN @ \cup {s} ELSE @,
             !.slot[pos] = s, !.pending = @ \cup {pos}, !.last = "settled"]

(* The last echo may be stale. Combinations include hidden IDs, exact
   duplicates, retries and newly accepted IDs after a dropped reply. *)
Echo(a,b,stale) ==
    LET batch == {a,b}
        valid == batch \subseteq (1..Visible) /\ ~stale
        accept == valid \/ (Fault = "stale" /\ batch \subseteq (1..Visible))
        remove == CASE accept /\ Fault = "prefix" -> 1..b
                    [] accept -> batch
                    [] Fault = "partial" /\ a <= Visible -> {a}
                    [] Fault = "hidden" /\ ~stale -> batch
                    [] OTHER -> {}
        delta == IF Fault = "dup" /\ valid THEN 2 ELSE Cardinality(remove \cap x.pending)
        kind == CASE ~valid -> "refused"
                  [] batch \subseteq x.acknowledged -> "replay"
                  [] a = b -> "dup"
                  [] OTHER -> "ok"
    IN x' = [x EXCEPT
        !.pending = @ \ remove,
        !.removed = @ + delta,
        !.acknowledged = IF valid THEN @ \cup batch ELSE @,
        !.journal = IF Fault = "debt" /\ valid THEN 1 ELSE @,
        !.last = kind]
Next ==
    \/ Scan \/ Admit
    \/ \E s \in Slots : Close(s)
    \/ \E a,b \in Slots, stale \in BOOLEAN : Echo(a,b,stale)
    \/ UNCHANGED v
Spec == Init /\ [][Next]_v

Exact ==
    /\ x.completed = Cardinality(Finished)
    /\ x.indexed = Cardinality(x.base \cap (1..x.scanned))
    /\ x.late = (Finished \ x.base) \cap ((x.scanned+1)..Old)
    /\ Visible = IF x.scanned = Old THEN x.completed ELSE x.indexed
    /\ 0 <= x.indexed /\ x.indexed <= Cut /\ Cut <= x.completed
    /\ x.completed <= x.size /\ x.size <= Cap
    /\ (x.scanned = Old => x.late = {})
    /\ x.pending = Filled \ x.acknowledged
    /\ x.acknowledged \subseteq (1..Visible)
    /\ x.removed = Cardinality(x.acknowledged)
    /\ x.journal = 0
    /\ \A i \in Slots : (i \in Filled) = (x.slot[i] # 0)
    /\ \A s \in x.base \cap (1..x.scanned) :
           x.slot[Cardinality(x.base \cap (1..s))] = s
    /\ \A i \in 1..Len(x.tail) : x.slot[Cut+i] = x.tail[i]
    /\ (Oldest > 0 => Oldest \in Filled /\ Oldest \notin x.acknowledged)

NeverHidden == ~(x.scanned = 1 /\ x.indexed = 1 /\ x.completed = Cap /\ Visible = 1)
NeverSkipped == ~(x.last = "skipped" /\ x.scanned = Old /\ x.late = {})
NeverSparse == ~(x.acknowledged = {2} /\ Oldest = 1 /\ 3 \in Ready)
NeverReplay == ~(x.last = "replay" /\ x.removed = 1)
NeverRefused == ~(x.last = "refused" /\ Oldest = 2)
NeverDrained == ~(x.removed = Cap /\ x.pending = {})
=============================================================================
