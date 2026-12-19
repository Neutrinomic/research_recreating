---- MODULE Roster ----
EXTENDS Naturals, Sequences
CONSTANT Fault
VARIABLES pair, revision, receipt, owner, phase, high, published, retained, discarded, blockedOnce, result

vars == <<pair,revision,receipt,owner,phase,high,published,retained,discarded,blockedOnce,result>>
Initial == {1,2}
Pairs == {Initial,{2,3},{1,3}}
Uploader == 1..3
Reviewer == 4
Limit == 2
Orphan == owner # 0 /\ owner \notin pair
Init == /\ pair=Initial /\ revision=0 /\ receipt = <<>>
        /\ owner=0 /\ phase=0 /\ high=0 /\ published={} /\ retained={}
        /\ discarded={} /\ blockedOnce=FALSE /\ result="idle"

\* A single relevant mismatch represents the indicated authenticated field.
\* All the remaining unchanged fields are exact. A paused or unauthorized
\* call and a stale roster retry can occur at any captured revision.
Mismatch == {"Target","Pair","Staged","Digest","Identity","Approver",
             "Controller","Paused","Factory","Version","Revision"}
Rotate(next,att) ==
    LET regrant == Orphan /\ owner \in next
        full == revision >= Limit
    IN /\ next \in Pairs \ {pair}
       /\ att="Exact" \/ att=Fault
       /\ ~full \/ Fault="Capacity"
       /\ ~regrant \/ Fault="Restore"
       /\ pair'=IF Fault="Partial" THEN {} ELSE next
       /\ revision'=revision+1
       /\ receipt'=IF Fault="Receipt" THEN <<>> ELSE Append(receipt,next)
       /\ retained'=IF Fault="History" THEN {} ELSE retained
       /\ blockedOnce'=(blockedOnce \/ (owner#0 /\ owner \notin next))
       /\ result' \in (IF regrant \/ full \/ att#"Exact" THEN {"breach"}
                      ELSE {"changed","lost"})
       /\ UNCHANGED <<owner,phase,high,published,discarded>>

\* An exact old proposal made by the original current controller replays
\* a receipt even after the roster changed again. A different caller or
\* a different request for that old revision cannot claim that receipt.
Replay ==
    /\ revision>0
    /\ result' \in (IF Fault="Forged" THEN {"breach"} ELSE {"observed","different"})
    /\ pair'=IF Fault="Replay" THEN receipt[1] ELSE pair
    /\ UNCHANGED <<revision,receipt,owner,phase,high,published,retained,discarded,blockedOnce>>
Start(u) ==
    /\ phase=0 /\ high<2
    /\ u \in pair \/ Fault="Start"
    /\ owner'=u /\ phase'=1 /\ high'=high+1
    /\ result'=IF u \in pair THEN "started" ELSE "breach"
    /\ UNCHANGED <<pair,revision,receipt,published,retained,discarded,blockedOnce>>
Progress(u) ==
    /\ phase \in {1,2}
    /\ u=owner \/ Fault="Takeover"
    /\ u \in pair \/ (phase=1 /\ Fault="Append") \/ (phase=2 /\ Fault="Seal")
    /\ phase'=phase+1
    /\ result'=IF u=owner /\ u \in pair THEN "progress" ELSE "breach"
    /\ UNCHANGED <<pair,revision,receipt,owner,high,published,retained,discarded,blockedOnce>>
Clear(u) ==
    /\ phase>0 /\ (u=Reviewer \/ (u=owner /\ (~Orphan \/ Fault="Clear")))
    /\ owner'=0 /\ phase'=0 /\ discarded'=discarded \cup {high}
    /\ result'=IF Orphan /\ u#Reviewer THEN "breach" ELSE IF Orphan THEN "rescued" ELSE "clear"
    /\ UNCHANGED <<pair,revision,receipt,high,published,retained,blockedOnce>>
Publish(u) ==
    /\ phase=3 /\ (u=Reviewer \/ Fault="Approve") /\ (~Orphan \/ Fault="Publish")
    /\ owner'=0 /\ phase'=0
    /\ published'=published \cup {high} /\ retained'=retained \cup {high}
    /\ result'=IF Orphan \/ u#Reviewer THEN "breach" ELSE "published"
    /\ UNCHANGED <<pair,revision,receipt,high,discarded,blockedOnce>>
Refusal ==
    /\ result' \in ({"stale","revoked-controller","factory"} \cup
       (IF Orphan THEN {"blocked"} ELSE {}) \cup
       (IF revision=Limit THEN {"full"} ELSE {}))
    /\ UNCHANGED <<pair,revision,receipt,owner,phase,high,published,retained,discarded,blockedOnce>>
Next ==
    \/ \E p \in Pairs, a \in Mismatch \cup {"Exact"} : Rotate(p,a)
    \/ Replay
    \/ \E u \in Uploader : Start(u) \/ Progress(u)
    \/ \E u \in Uploader \cup {Reviewer} : Publish(u) \/ Clear(u)
    \/ Refusal
Spec == Init /\ [][Next]_vars
SafeRoster ==
    /\ result#"breach" /\ pair \in Pairs
    /\ revision=Len(receipt) /\ revision <= Limit
    /\ pair=(IF revision=0 THEN Initial ELSE receipt[revision])
    /\ (phase=0)=(owner=0)
    /\ published=retained /\ discarded \cap retained={}
    /\ (Orphan => blockedOnce)
NeverLost == result#"lost"
NeverReplay == ~(result="observed" /\ revision=2 /\ pair#receipt[1])
NeverABA == ~(result="different" /\ revision=2 /\ pair=Initial)
NeverCapacity == result#"full"
NeverStale == result#"stale"
NeverRevoked == result#"revoked-controller"
NeverFactory == result#"factory"
NeverPartial == ~(result="blocked" /\ phase=1)
NeverSealed == ~(result="blocked" /\ phase=3)
NeverClear == ~(result="rescued" /\ revision=Limit)
NeverRetained == ~(result="changed" /\ 1 \in retained /\ phase>0)
NeverRestart == ~(blockedOnce /\ 1 \in discarded /\ 2 \in retained)
NeverKeep == ~(result="progress" /\ revision=1 /\ owner \in pair)
====
