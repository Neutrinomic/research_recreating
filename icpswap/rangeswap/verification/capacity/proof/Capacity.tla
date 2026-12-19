----------------------------- MODULE Capacity -----------------------------
EXTENDS Naturals
CONSTANT Fault
\* A short prefix, an extension, two independently reserved withdrawal
\* rights, a position close, and four background writes. A row is either
\* terminal at admission or has up to four more writes (including payout).
VARIABLES rows, history, pending, rights, close, writes, opened, frozen,
          lost, paid, nonce, held
v == <<rows,history,pending,rights,close,writes,opened,frozen,lost,paid,nonce,held>>
Prefix == 2
Ordinary == 6
MaxRows == Ordinary+3
MaxRecords == Prefix*5+2*3+5+4+1
Reserve == 2*3+5+4
Init ==
    /\ rows = 0 /\ history = 0 /\ pending = 0 /\ rights = 2
    /\ close = 1 /\ writes = 4 /\ opened = FALSE /\ frozen = FALSE
    /\ lost = FALSE /\ paid = 0 /\ nonce = 0 /\ held = 0
Continue ==
    /\ rows < (IF Fault="Slots" THEN Ordinary+1 ELSE Ordinary)
    /\ history + (IF Fault="Debt" THEN 0 ELSE pending*5)
       + (IF Fault="Reserve" THEN 4 ELSE Reserve)
       + (IF Fault="Fence" THEN 4 ELSE 5) <= MaxRecords
Admit(more) ==
    /\ ~frozen /\ (rows < Prefix \/ Continue)
    /\ rows' = rows+1 /\ history'=history+1
    /\ opened' = (opened \/ rows >= Prefix)
    /\ pending'=pending+more /\ nonce'=nonce+more /\ held'=held+more
    /\ UNCHANGED <<rights,close,writes,frozen,lost,paid>>
Settle(cost) ==
    /\ pending>0 /\ (~lost \/ Fault="Release")
    /\ pending'=pending-1 /\ history'=history+cost
    /\ held'=held-1 /\ paid'=paid+(IF lost THEN 0 ELSE 1)
    /\ UNCHANGED <<rows,rights,close,writes,opened,frozen,lost,nonce>>
Unknown ==
    /\ pending>0 /\ ~lost /\ lost'=TRUE
    /\ UNCHANGED <<rows,history,pending,rights,close,writes,opened,frozen,paid,nonce,held>>
Evidence ==
    /\ lost /\ lost'=FALSE
    /\ UNCHANGED <<rows,history,pending,rights,close,writes,opened,frozen,paid,nonce,held>>
Exit ==
    /\ rows>=Prefix /\ rights>0
    /\ rights'=rights-1 /\ history'=history+3 /\ rows'=rows+1 /\ frozen'=TRUE
    /\ UNCHANGED <<pending,close,writes,opened,lost,paid,nonce,held>>
Burn ==
    /\ rows>=Prefix /\ close=1
    /\ close'=0 /\ rows'=rows+1 /\ history'=history+5
    /\ UNCHANGED <<pending,rights,writes,opened,frozen,lost,paid,nonce,held>>
Policy ==
    /\ writes>0 /\ writes'=writes-1 /\ history'=history+1
    /\ UNCHANGED <<rows,pending,rights,close,opened,frozen,lost,paid,nonce,held>>
Next == Admit(0) \/ Admit(1) \/ Settle(1) \/ Settle(4) \/ Unknown \/ Evidence
        \/ Exit \/ Burn \/ Policy \/ UNCHANGED v
Spec == Init /\ [][Next]_v
Headroom ==
    /\ rows+rights+close <= MaxRows
    /\ history+4*pending+3*rights+5*close+writes <= MaxRecords
    /\ held=pending /\ held+paid=nonce
    /\ (lost => held>0)
NeverContinue == ~opened
NeverFull == ~(rows=MaxRows /\ opened)
NeverBlocked == ~(~Continue /\ rows<Ordinary /\ lost)
NeverTail == ~(lost /\ frozen /\ rights=0 /\ close=0)
NeverPaid == ~(opened /\ paid>=3)
=============================================================================
