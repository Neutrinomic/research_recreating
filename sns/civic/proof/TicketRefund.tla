------------------------------ MODULE TicketRefund -----------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES swap, funds, quote, paid, cover, end, extra, retry, lost, pending
vars == <<swap,funds,quote,paid,cover,end,extra,retry,lost,pending>>
\* A covered depositor with no accepted participation. Each token represents
\* an admission and its completion. Ordinary credits and disbursements have
\* their own floor. This is the remaining capacity above those obligations.
Init == /\ swap=3 /\ funds=3 /\ quote="None" /\ paid=0 /\ cover=0 /\ end="Open"
        /\ extra=0 /\ retry=0 /\ lost=FALSE /\ pending=FALSE
New == /\ end="Open" /\ quote="None" /\ swap>=2 /\ funds>=1
       /\ quote'="Issued" /\ cover'=IF Fault="Omit" THEN 0 ELSE 1
       /\ swap'=swap-1 /\ UNCHANGED <<funds,paid,end,extra,retry,lost,pending>>
Discard == /\ quote="Issued" /\ quote'="Removed"
           /\ cover'=IF Fault="Forget" THEN 0 ELSE cover
           /\ UNCHANGED <<swap,funds,paid,end,extra,retry,lost,pending>>
Close == /\ end="Open" /\ end' \in {"Abort","Commit"}
         /\ UNCHANGED <<swap,funds,quote,paid,cover,extra,retry,lost,pending>>
Other == /\ end#"Open" /\ swap>(IF Fault="Swap" THEN 0 ELSE cover)
         /\ funds>(IF Fault="Funds" THEN 0 ELSE cover)
         /\ swap'=swap-1 /\ funds'=funds-1 /\ extra'=extra+1
         /\ UNCHANGED <<quote,paid,cover,end,retry,lost,pending>>
\* A non-ticket deposit that raises a prior bid uses only the Swap journal.
More == /\ end="Open" /\ swap>(IF Fault="Refresh" THEN 0 ELSE cover)
        /\ swap'=swap-1 /\ UNCHANGED <<quote,funds,paid,cover,end,extra,retry,lost,pending>>
Check == /\ end#"Open" /\ funds>(IF Fault="Retry" THEN 0 ELSE cover)
         /\ funds'=funds-1 /\ retry'=retry+1
         /\ UNCHANGED <<quote,swap,paid,cover,end,extra,lost,pending>>
Ready == end#"Open" /\ quote#"None" /\ paid=0 /\ ~pending
Claim == /\ Ready /\ funds>0 /\ swap>0
         /\ swap'=swap-1 /\ funds'=funds-1
         /\ cover'=IF Fault="Leak" THEN cover ELSE 0
         /\ pending'=TRUE /\ lost'=(Fault="Redirect")
         /\ UNCHANGED <<quote,end,extra,retry,paid>>
Settle == /\ pending /\ paid'=IF Fault="Twice" THEN 2 ELSE 1
          /\ pending'=FALSE
          /\ UNCHANGED <<swap,funds,quote,cover,end,extra,retry,lost>>
Next == New \/ Discard \/ Close \/ Other \/ More \/ Check \/ Claim \/ Settle \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
TicketRefundSafe ==
  /\ ~lost /\ paid<=1 /\ cover<=swap /\ cover<=funds
  /\ (cover=1) = (quote#"None" /\ ~pending /\ paid=0)
  /\ (Ready => ENABLED Claim)
NeverDirect == ~(paid=1 /\ quote="Issued")
NeverCancel == ~(paid=1 /\ quote="Removed")
NeverAbort == ~(paid=1 /\ end="Abort" /\ funds=0 /\ swap=0)
NeverCommit == ~(paid=1 /\ end="Commit" /\ funds=0 /\ swap=0)
NeverPressure == ~(paid=1 /\ extra>0 /\ retry>0)
NeverDeferred == ~(pending /\ funds=0 /\ swap=0)
=============================================================================
