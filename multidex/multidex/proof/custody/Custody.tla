------------------------------ MODULE Custody ------------------------------
EXTENDS Integers, Sequences
L == INSTANCE ICRCLedger
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES ledgers, book, paused, upgraded, event
vars == <<ledgers, book, paused, upgraded, event>>
Assets == {"base","quote"}
B == "base"
Q == "quote"
Exchange == L!Account("exchange",11)
Payer(k) == L!Account(IF k = B THEN "bob" ELSE "alice",7)
Recipient(k) == L!Account(IF k = B THEN "alice" ELSE "bob",8)
Policy == L!Policy(1,10,0,FALSE)
Amount(k) == IF k = B THEN 1000 ELSE 250000
Payout(k) == IF k = B THEN 999 ELSE 99949
Inbound(k) == L!Transfer(7,Exchange,Amount(k),1,7,0)
Outbound(k) == L!Transfer(11,Recipient(k),Payout(k),1,8,1)
Balances(k) ==
    [a \in {L!Key(Payer(k)),L!Key(Recipient(k)),L!Key(Exchange)} |->
      IF a = L!Key(Payer(k)) THEN Amount(k)+1 ELSE 0]
Zero == [k \in Assets |-> 0]
Init ==
    /\ ledgers = [k \in Assets |-> L!Start(Balances(k))]
    /\ book = [free |-> Zero, held |-> Zero, filled |-> FALSE, status |-> "new",
               credit |-> [k \in Assets |-> FALSE], earned |-> Zero,
               phase |-> [k \in Assets |-> "none"], lock |-> Zero,
               treasury |-> 0, pool |-> 0]
    /\ paused = FALSE /\ upgraded = FALSE /\ event = "new"

\* Both ledgers can have block 0. A block ID is meaningful only with its
\* ledger. Here history is an authenticated oracle, checked in Deposit.
Deposited(k) == Len(ledgers[k].history)>0
Paid(k) == Len(ledgers[k].history)=2
PayIn(k) ==
    /\ ~Deposited(k)
    /\ LET r == L!Apply(ledgers[k], Policy, 0, Payer(k).owner, Inbound(k))
       IN /\ r.status = "Ok" /\ ledgers' = [ledgers EXCEPT ![k] = r.state]
    /\ event' = "paidIn" /\ UNCHANGED <<book,paused,upgraded>>
Local(post,tag) ==
    /\ book' = IC!Commit(book,post,TRUE,TRUE)
    /\ event' = tag /\ UNCHANGED <<ledgers,paused,upgraded>>
Credit(k) ==
    /\ Deposited(k)
    /\ ledgers[k].history[1] = [caller |-> Payer(k).owner,arg |-> Inbound(k)]
    /\ (~book.credit[k] \/ Fault = "repeat")
    /\ LET dest == IF Fault = "unit" THEN IF k = B THEN Q ELSE B ELSE k
       IN Local([book EXCEPT !.credit[k] = TRUE, !.free[dest] = @ + Amount(k)],"credit")

\* Milli-units are exact for this two-unit bid and one-unit maker.
Place ==
    /\ ~paused /\ book.status = "new"
    /\ book.free[B] >= 1000 /\ book.free[Q] >= 202202
    /\ Local([book EXCEPT !.free[B] = @-1000, !.held[B] = 1000,
              !.free[Q] = @-202202, !.held[Q] = 202202, !.status = "sealed"],"placed")
Fill ==
    /\ book.status = "sealed" /\ (~paused \/ Fault = "pause")
    /\ LET post == [book EXCEPT !.held[B] = 0, !.held[Q] = 101101, !.free[Q] = @+1001,
                    !.earned[B] = 1000, !.earned[Q] = 99950,
                    !.pool = 75, !.treasury = IF Fault = "fee" THEN 74 ELSE 75,
                    !.status = "partial", !.filled = TRUE]
       IN \E trap \in BOOLEAN :
          /\ book' = IC!Commit(book,post,~trap,TRUE)
          /\ event' = IF trap THEN "reverted" ELSE "filled"
    /\ UNCHANGED <<ledgers,paused,upgraded>>
Cancel ==
    /\ book.status \in {"sealed","partial"}
    /\ Local([book EXCEPT !.free[B] = @+book.held[B], !.free[Q] = @+book.held[Q],
                !.held = Zero, !.status = "closed"], "cancelled")

\* Each payout has its own persistent reservation. Only a locked,
\* undispatched payout may be locally abandoned in this composition.
Reserve(k) ==
    /\ book.phase[k] = "none" /\ book.earned[k] >= Payout(k)+1
    /\ LET cost == Payout(k) + (IF Fault = "net" THEN 0 ELSE 1)
       IN Local([book EXCEPT !.phase[k]="locked", !.earned[k]=@-cost, !.lock[k]=cost],"reserve")
Send(k) ==
    /\ book.phase[k] \in {"locked","unknown"}
    /\ LET r == L!Apply(ledgers[k],Policy,1,Exchange.owner,Outbound(k))
           post == [book EXCEPT !.phase[k]="confirmed", !.lock[k]=0]
       IN /\ r.status \in {"Ok","Duplicate"}
          /\ ledgers' = [ledgers EXCEPT ![k] = r.state]
          /\ \E delivery \in {"reply","lost","trap"} :
                LET prior == [book EXCEPT !.phase[k]="unknown"]
                IN /\ book' = IC!Commit(prior,post,delivery="reply",delivery#"trap")
                   /\ event' = IF r.status="Duplicate" THEN "dup" ELSE delivery
    /\ UNCHANGED <<paused,upgraded>>
Silent(k) ==
    /\ book.phase[k]="locked"
    /\ Local([book EXCEPT !.phase[k]="unknown"],"noReceipt")
Reconcile(k) ==
    /\ book.phase[k]="unknown" /\ Paid(k)
    /\ ledgers[k].history[2] = [caller |-> Exchange.owner, arg |-> Outbound(k)]
    /\ Local([book EXCEPT !.phase[k]="confirmed", !.lock[k]=0],"proven")
Refund(k) ==
    /\ book.phase[k]="locked" \/ (Fault="timeout" /\ book.phase[k]="unknown")
    /\ Local([book EXCEPT !.earned[k]=@+book.lock[k], !.lock[k]=0, !.phase[k]="failed"],"refuse")

Freeze == /\ ~paused /\ paused'=TRUE /\ event'="paused" /\ UNCHANGED <<book,ledgers,upgraded>>
Upgrade ==
    /\ ~upgraded /\ upgraded'=TRUE /\ event'="upgrade"
    /\ book'=IF Fault="forget" THEN [book EXCEPT !.lock = Zero] ELSE book
    /\ UNCHANGED <<ledgers,paused>>
Synthetic ==
    /\ Fault="grant" /\ Local([book EXCEPT !.free[Q]=@+250000],"grant")
Next == (\E k \in Assets : PayIn(k) \/ Credit(k) \/ Reserve(k) \/ Send(k)
                          \/ Silent(k) \/ Reconcile(k) \/ Refund(k))
        \/ Place \/ Fill \/ Cancel \/ Freeze \/ Upgrade \/ Synthetic \/ UNCHANGED vars

\* Paid is a proof-only fact about the peer. Unknown outcomes supply no cash.
\* A present but as-yet uncredited deposit is a liability, never surplus.
PendingIn(k) == IF Deposited(k) /\ ~book.credit[k] THEN Amount(k) ELSE 0
InTransit(k) == IF Paid(k) /\ book.phase[k]="unknown" THEN Payout(k)+1 ELSE 0
Protocol(k) == IF k=Q THEN book.pool + book.treasury ELSE 0
Reserves(k) == ledgers[k].balances[L!Key(Exchange)]
Nonpending(k) == book.free[k]+book.held[k]+book.earned[k]+Protocol(k)+PendingIn(k)
AssetSafety(k) ==
    /\ book.credit[k] => Deposited(k)
    /\ InTransit(k)<=book.lock[k]
    /\ Reserves(k)+InTransit(k) = Nonpending(k)+book.lock[k]
    /\ Reserves(k)>=Nonpending(k)
    /\ book.lock[k] = (IF book.phase[k] \in {"locked","unknown"} THEN Payout(k)+1 ELSE 0)
    /\ book.phase[k]="confirmed" => Paid(k)
    /\ Paid(k) => book.phase[k] \in {"confirmed","unknown"}
    /\ ledgers[k].balances[L!Key(Recipient(k))] = (IF Paid(k) THEN Payout(k) ELSE 0)
    /\ book.earned[k] = (IF book.filled /\ book.phase[k] \in {"none","failed"} THEN Payout(k)+1 ELSE 0)
    /\ book.free[k]>=0 /\ book.held[k]>=0
CustodySafety ==
    /\ \A k \in Assets : AssetSafety(k)
    /\ book.filled => (book.credit[B] /\ book.credit[Q] /\ book.treasury=75 /\ book.pool=75)
    /\ event="filled" => ~paused
    /\ event="reverted" => book.status="sealed" /\ ~book.filled
    /\ book.filled /\ book.status="closed" => book.free[Q]=149900

NeverRoundTrip == ~(book.status="closed" /\ \A k \in Assets : book.phase[k]="confirmed")
NeverTwoUnknown == ~(\A k \in Assets : Paid(k) /\ book.phase[k]="unknown")
NeverMixed == ~(Paid(B) /\ ~Paid(Q) /\ book.phase[Q]="unknown")
NeverUpgrade == ~(event="upgrade" /\ Paid(B) /\ book.phase[B]="unknown")
NeverReconciled == ~(event="proven" /\ paused /\ upgraded)
NeverDuplicate == ~(event="dup" /\ book.phase[B]="confirmed")
NeverTrap == ~(event="trap" /\ Paid(B) /\ book.phase[B]="unknown")
NeverRefund == ~(book.phase[B]="failed" /\ book.phase[Q]="confirmed")
NeverRollback == ~(event="reverted")
NeverExitPaused == ~(event="cancelled" /\ paused /\ book.filled)
=============================================================================
