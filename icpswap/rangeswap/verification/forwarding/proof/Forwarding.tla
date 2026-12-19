-------------------------- MODULE Forwarding --------------------------
EXTENDS Naturals, Sequences
CONSTANT Bug
\* Two equal neighboring fills. A fifth fill can arrive after the send.
Log == <<1, 2, 2, 1, 2>>
VARIABLES count, saved, confirmed, pending, phase, bad, replay
v == <<count,saved,confirmed,pending,phase,bad,replay>>
Init ==
  /\ count=0 /\ saved = <<>> /\ confirmed=0 /\ pending=0
  /\ phase="idle" /\ bad=FALSE /\ replay=FALSE

AppendFill ==
  /\ count < Len(Log) /\ count'=count+1
  /\ UNCHANGED <<saved,confirmed,pending,phase,bad,replay>>
Send ==
  /\ phase="idle"
  /\ pending' \in {k \in (confirmed+1)..count : k <= confirmed+4}
  /\ phase'="sent" /\ UNCHANGED <<count,saved,confirmed,bad,replay>>
Ack ==
  /\ phase="sent" /\ phase'="queued"
  /\ confirmed'=IF Bug="Ack" THEN pending ELSE confirmed
  /\ UNCHANGED <<count,saved,pending,bad,replay>>

\* Replay a committed prefix after a lost or malformed receipt. The entire
\* batch must be checked before writing a fresh suffix.
Expected == SubSeq(Log,confirmed+1,pending)
Corrupt == Append(SubSeq(Expected,1,Len(Expected)-1),3)
Receive ==
  /\ phase="queued"
  /\ saved'=SubSeq(Log,1,IF pending > Len(saved) THEN pending ELSE Len(saved))
  /\ replay'=(replay \/ Len(saved)>confirmed)
  /\ phase'="indexed" /\ UNCHANGED <<count,confirmed,pending,bad>>
Reject ==
  /\ phase="queued" /\ pending>confirmed+1
  /\ LET leaking == Bug="Partial" /\ Len(saved)=confirmed IN
        /\ saved'=IF leaking THEN saved \o SubSeq(Corrupt,1,Len(Corrupt)-1) ELSE saved
        /\ bad'=(bad \/ leaking)
  /\ UNCHANGED <<count,confirmed,pending,phase,replay>>
Reply ==
  /\ phase="indexed"
  /\ \E last \in (confirmed+1)..count, conflict \in BOOLEAN :
     LET payload == IF conflict THEN Corrupt ELSE SubSeq(Log,confirmed+1,last)
         exact == payload=Expected
         accepted == CASE Bug="Short" -> exact \/ (Len(payload)>=2 /\ Len(payload)<Len(Expected) /\ payload=SubSeq(Expected,1,Len(payload)))
                       [] Bug="Long" -> exact \/ (Len(Expected)>=2 /\ Len(payload)>Len(Expected) /\ Len(payload)<=4 /\ SubSeq(payload,1,Len(Expected))=Expected)
                       [] Bug="Content" -> exact \/ (Len(payload)>=2 /\ Len(payload)=Len(Expected))
                       [] OTHER -> exact
     IN /\ confirmed'=IF accepted THEN pending ELSE confirmed
        /\ bad'=(bad \/ (accepted /\ ~exact))
  /\ pending'=0 /\ phase'="idle"
  /\ UNCHANGED <<count,saved,replay>>
Next == AppendFill \/ Send \/ Ack \/ Receive \/ Reject \/ Reply \/ UNCHANGED v
Spec == Init /\ [][Next]_v
Exact ==
  /\ ~bad /\ saved=SubSeq(Log,1,Len(saved))
  /\ confirmed <= Len(saved) /\ Len(saved)<=count
  /\ IF phase="idle" THEN pending=0 ELSE confirmed<pending /\ pending<=count /\ pending<=confirmed+4
NeverAckBeforeIndex == ~(phase="queued" /\ pending=4 /\ Len(saved)=0)
NeverConcurrent == ~(phase="queued" /\ pending=4 /\ count=5 /\ confirmed=0)
NeverReplay == ~(replay /\ confirmed=4)
NeverMixed == ~(confirmed=4 /\ pending=5)
NeverDone == ~(confirmed=5)
========================================================================
