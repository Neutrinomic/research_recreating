--------------------------- MODULE ExitRollover ---------------------------
EXTENDS Integers, Sequences, FiniteSets
L == INSTANCE ICRCLedger
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES app, peer, now, event
vars == <<app, peer, now, event>>

\* Common rows are full. Alice and Bob each occupy one dedicated slot
\* on each of two assets. Only ledger 1 executes transfers in this slice.
Account(who) == L!Account(who,L!None)
Vault == L!Key(Account("exchange"))
Balances == [a \in {Vault,L!Key(Account("alice")),L!Key(Account("bob"))} |->
               IF a = Vault THEN 510 ELSE 0]
Row(who,key,amount,t) ==
    [owner |-> who, key |-> key, asset |-> 1, amount |-> amount, fee |-> 10,
     created |-> t, phase |-> "prepared", block |-> L!None]
First == Row("alice",7,100,1)
Bob == [Row("bob",7,200,1) EXCEPT !.phase = "sent"]
Side == [who \in {"alice","bob"} |->
          [owner |-> who, key |-> 8, asset |-> 0, amount |-> 10000, fee |-> 1000, held |-> 11000]]
Active == {"prepared","sent","unknown"}
Final == {"paid","refused","cancelled","absent"}
Gross(r) == r.amount + r.fee
Arg(r) == L!Transfer(L!None,Account(r.owner),r.amount,r.fee,r.key,r.created)
Pay(r) == L!Apply(peer,L!Policy(10,1,0,FALSE),now,"exchange",Arg(r))
Hits(r) == {i \in DOMAIN peer.history :
                peer.history[i] = [caller |-> "exchange",arg |-> Arg(r)]}
Present(r) == Hits(r) # {}
Old == {app.retired[i] : i \in DOMAIN app.retired}
Rows == Old \cup {app.row,app.bob}
Paid == {r \in Rows : r.phase = "paid"}
Init ==
    /\ app = [row |-> First, cash |-> 190, held |-> 110, retired |-> <<>>,
              bob |-> Bob, side |-> Side, used |-> {}]
    /\ peer = L!Start(Balances) /\ now = 1 /\ event = "begin"

Tick ==
    /\ now < 5 /\ now' = now + 1 /\ event' = "tick" /\ UNCHANGED <<app,peer>>
Phase(from,to) ==
    /\ app.row.phase = from
    /\ app' = [app EXCEPT !.row.phase = to]
    /\ event' = to /\ UNCHANGED <<peer,now>>
Dispatch == Phase("prepared","sent")
Ambiguous == Phase("sent","unknown")

\* The ledger can commit independently of callback delivery.
Deliver(r) ==
    /\ r.phase \in {"sent","unknown"} /\ ~Present(r)
    /\ Pay(r).status = "Ok" /\ peer' = Pay(r).state
    /\ event' = "ledger" /\ UNCHANGED <<app,now>>
Confirm(r) ==
    /\ r.phase \in {"sent","unknown"}
    /\ \E i \in Hits(r) :
        LET id == <<r.asset,i-1>>
            settled == [r EXCEPT !.phase = "paid", !.block = i-1]
            next == IF r.owner = "alice"
                    THEN [app EXCEPT !.row = settled, !.held = @ - Gross(r)]
                    ELSE [app EXCEPT !.bob = settled]
        IN /\ id \notin app.used
           /\ app' = [next EXCEPT !.used = @ \cup {id}]
    /\ event' = "paid" /\ UNCHANGED <<peer,now>>

\* No retry in this slice. A fresh definitive TooOld for the single send
\* differs from an ambiguous result requiring a complete historical scan.
Release(to) ==
    /\ app' = [app EXCEPT !.row.phase = to, !.held = @ - Gross(app.row),
                 !.cash = @ + app.row.amount + (IF Fault = "fee" THEN 0 ELSE app.row.fee)]
    /\ event' = to /\ UNCHANGED <<peer,now>>
Cancel == app.row.phase = "prepared" /\ Release("cancelled")
Refuse ==
    /\ app.row.phase = "sent" /\ ~Present(app.row)
    /\ Pay(app.row).status = "TooOld" /\ Release("refused")
\* A complete, fenced history read is abstracted by a boolean certificate.
\* ExitRecovery checks how the certificate is obtained despite a late send.
ProveAbsent(fenced) ==
    /\ app.row.phase = "unknown" /\ ~Present(app.row)
    /\ now > app.row.created + 1 \/ Fault = "early"
    /\ IF fenced THEN Release("absent")
       ELSE IF Fault = "unfenced" THEN
              /\ app' = [app EXCEPT !.row.phase = "absent", !.held = 0, !.cash = @ + app.held]
              /\ event' = "badFrame" /\ UNCHANGED <<peer,now>>
            ELSE event' = "noFence" /\ UNCHANGED <<app,peer,now>>

\* One spare history entry is required. The fresh lock, retired identity
\* and retained block are one IC commit or the whole message rolls back.
Rotate(trap,room) ==
    /\ app.row.key = 7
    /\ LET done == app.row.phase \in Final
           legal == done /\ room /\ ~trap
           candidate == [app EXCEPT
             !.row = Row("alice",9,180,now), !.cash = @ - 190, !.held = 190,
             !.retired = IF Fault = "forget" THEN @ ELSE Append(@,app.row),
             !.used = IF Fault = "block" THEN @ \ {<<1,app.row.block>>} ELSE @,
             !.side = IF Fault = "isolation" THEN [@ EXCEPT !["bob"].held = 0] ELSE @]
           allow == (done \/ (Fault = "pending" /\ app.row.phase = "unknown"))
                    /\ app.cash >= 190 /\ (~trap \/ Fault = "trap")
       IN /\ app' = IC!Commit(app,candidate,allow,room \/ Fault = "capacity")
          /\ event' = CASE legal # (app' # app) -> "badFrame"
                         [] ~done -> "busy"
                         [] ~room -> "full"
                         [] trap -> "rollback"
                         [] OTHER -> "rotated"
    /\ UNCHANGED <<peer,now>>

\* An independent preflight probes retired keys across operation and asset
\* boundaries, even when replacing the current slot would itself be blocked.
Replay ==
    /\ app.row.key = 9 /\ app.cash >= 110
    /\ LET fresh == ~(\E r \in Rows : r.owner = "alice" /\ r.key = 7
                        /\ (Fault # "replay" \/ r \notin Old))
       IN /\ app' = IF fresh THEN [app EXCEPT !.cash = @ - 110, !.held = @ + 110] ELSE app
          /\ event' = IF app' # app THEN "badFrame" ELSE "oldKey"
    /\ UNCHANGED <<peer,now>>

\* A delayed response still carries the original owner, asset and key.
\* The slot number and an in-flight status alone do not authorize a write.
LateReply(prior) ==
    /\ app.row.phase \in {"sent","unknown"}
    /\ prior.phase = "paid"
    /\ LET match == (prior.owner = app.row.owner \/ Fault = "owner")
                    /\ prior.asset = app.row.asset
                    /\ (prior.key = app.row.key \/ Fault = "late")
           next == [app EXCEPT !.row.phase = "paid", !.row.block = prior.block, !.held = 0]
       IN /\ app' = IF match THEN next ELSE app
          /\ event' = IF app' # app THEN "badFrame"
                      ELSE IF prior.owner = "alice" THEN "late" ELSE "foreign"
    /\ UNCHANGED <<peer,now>>

Next ==
    \/ Tick \/ Dispatch \/ Ambiguous \/ Cancel \/ Refuse
    \/ \E fenced \in BOOLEAN : ProveAbsent(fenced)
    \/ \E r \in {app.row,app.bob} : Deliver(r) \/ Confirm(r)
    \/ Rotate(FALSE,TRUE) \/ Rotate(TRUE,TRUE) \/ Rotate(FALSE,FALSE)
    \/ \E prior \in Old \cup {app.bob} : LateReply(prior)
    \/ Replay \/ UNCHANGED vars

\* Reconcile exact wallet principal, fee burn, unconfirmed ledger effects,
\* current locks, and settled ownership separately from the step guards.
Value(b,n) == IF b THEN n ELSE 0
Pending(r) == Value(Present(r) /\ r.phase # "paid",Gross(r))
Balance(who) == peer.balances[L!Key(Account(who))]
ExitRolloverSafety ==
    /\ event # "badFrame"
    /\ app.side = Side
    /\ app.bob = [Bob EXCEPT !.phase = app.bob.phase, !.block = app.bob.block]
    /\ app.bob.phase \in {"sent","paid"}
    /\ app.cash >= 0 /\ app.held = Value(app.row.phase \in Active,Gross(app.row))
    /\ app.row.key \in {7,9} /\ app.row.phase \in Active \cup Final
    /\ IF app.row.key = 7 THEN app.retired = <<>>
       ELSE Len(app.retired) = 1 /\ app.retired[1].key = 7 /\ app.retired[1].phase \in Final
    /\ \A r \in Rows :
         /\ Present(r) => r.phase \in {"sent","unknown","paid"}
         /\ IF r.phase = "paid" THEN Hits(r) = {r.block + 1} ELSE r.block = L!None
         /\ r.phase \in {"absent","refused"} => Pay(r).status = "TooOld"
    /\ app.used = {<<r.asset,r.block>> : r \in Paid}
    /\ Cardinality(app.used) = Cardinality(Paid)
    /\ Len(peer.history) = Cardinality({r \in Rows : Present(r)})
    /\ Balance("alice") = Value(Present(First),100)
          + Value(app.row.key = 9 /\ Present(app.row),180)
    /\ Balance("bob") = Value(Present(Bob),200)
    /\ Balance("exchange") + Balance("alice") + Balance("bob") + 10*Len(peer.history) = 510
    /\ app.cash + app.held + Value(app.row.phase = "paid",Gross(app.row))
          + Value(\E r \in Old : r.phase = "paid",110) = 300
    /\ Balance("exchange") + Pending(app.row) + Pending(app.bob)
          = app.cash + app.held + Value(app.bob.phase = "sent",210)

Rolled(why) == app.row.key = 9 /\ app.retired[1].phase = why
NeverTwice == ~(Rolled("paid") /\ app.row.phase = "paid" /\ app.cash = 0)
NeverBoth == ~(Rolled("paid") /\ app.row.phase = "paid" /\ app.bob.phase = "paid"
                /\ app.used = {<<1,0>>,<<1,1>>,<<1,2>>})
NeverRefused == ~(Rolled("refused") /\ app.row.phase = "paid")
NeverCancelled == ~(Rolled("cancelled") /\ app.row.phase = "paid")
NeverAbsent == ~(Rolled("absent") /\ app.row.phase = "paid")
NeverBusy == ~(event = "busy" /\ app.row.phase = "unknown" /\ Present(app.row))
NeverReplay == ~(event = "oldKey" /\ Rolled("cancelled") /\ app.cash >= 110)
NeverLate == ~(event = "late" /\ app.row.phase = "sent" /\ ~Present(app.row))
NeverForeign == ~(event = "foreign" /\ app.row.key = 7 /\ app.bob.key = 7)
NeverUnfenced == ~(event = "noFence" /\ app.row.phase = "unknown")
NeverFull == ~(event = "full" /\ app.row.phase = "paid")
NeverRollback == ~(event = "rollback" /\ app.row.phase = "paid")
=============================================================================
