--------------------------- MODULE Admission ---------------------------
EXTENDS Naturals
CONSTANT Bug
VARIABLES source, ledger, grant, state, pending, gate, seen, epoch, consumed, history, credited
v == <<source,ledger,grant,state,pending,gate,seen,epoch,consumed,history,credited>>
Init ==
  /\ source \in {"Staged","Pull"} /\ ledger \in 0..2 /\ grant \in 0..2
  /\ state="Initial" /\ pending=FALSE /\ gate=FALSE /\ seen=0 /\ epoch=0
  /\ consumed=FALSE /\ history=0 /\ credited=0
Return ==
  /\ source="Staged" /\ ~pending /\ state \in {"Initial","Read"}
  /\ pending'=TRUE
  /\ UNCHANGED <<source,ledger,grant,state,gate,seen,epoch,consumed,history,credited>>
Probe ==
  /\ state="Initial" /\ ~pending /\ state'="Read" /\ seen'=epoch
  /\ gate'=((ledger>=2 \/ Bug="NoBalance") /\ (source="Staged" \/ grant>=2 \/ Bug="NoGrant"))
  /\ UNCHANGED <<source,ledger,grant,pending,epoch,consumed,history,credited>>
Change ==
  /\ epoch=0 /\ state="Read" /\ epoch'=1
  /\ UNCHANGED <<source,ledger,grant,state,pending,gate,seen,consumed,history,credited>>
Admit ==
  /\ state="Read" /\ gate /\ (seen=epoch \/ Bug="Epoch") /\ (~pending \/ Bug="Overlap")
  /\ state'="Admitted" /\ history'=1
  /\ UNCHANGED <<source,ledger,grant,pending,gate,seen,epoch,consumed,credited>>
Settle ==
  /\ state="Admitted" /\ state'="Done" /\ consumed' \in BOOLEAN
  /\ credited'=IF consumed' \/ Bug="Credit" THEN 1 ELSE 0
  /\ UNCHANGED <<source,ledger,grant,pending,gate,seen,epoch,history>>
Next == Return \/ Probe \/ Change \/ Admit \/ Settle \/ UNCHANGED v
Spec == Init /\ [][Next]_v
Guard ==
   /\ (history=1 => (~pending /\ seen=epoch /\ ledger>=2 /\ (source="Staged" \/ grant>=2)))
   /\ (credited=1 => consumed)
NeverCover == ~(consumed /\ source="Pull")
NeverStage == ~(consumed /\ source="Staged")
NeverNoCredit == ~(state="Done" /\ credited=0)
NeverOverlap == ~(state="Read" /\ pending)
=============================================================================
