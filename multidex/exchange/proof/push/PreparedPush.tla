--------------------------- MODULE PreparedPush ---------------------------
EXTENDS Integers, Sequences, FiniteSets
L == INSTANCE ICRCLedger
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES app, direct, paused, now, waiting, event
vars == <<app, direct, paused, now, waiting, event>>

\* Same numeric key on two owner accounts. Each ledger's first block is 0.
Owners == 1..2
Assets == 0..1
Exits == Owners \X Assets
Owner == <<"alice","bob">>
Fee == <<1000,10>>
Amount == <<10000,100>>
Payer(k) == L!Account(Owner[k],L!None)
Vault == L!Account("exchange",L!None)
Balances(k) == [a \in {L!Key(Payer(k)), L!Key(Vault)} |->
                IF a = L!Key(Vault) THEN 0 ELSE Amount[k]+Fee[k]]
Start(k) == L!Start(Balances(k))
Pay(s,k,t) ==
    L!Apply(s, L!Policy(Fee[k],2,0,FALSE),t,Owner[k],
            L!Transfer(L!None,Vault,Amount[k],Fee[k],7,IF k = 1 THEN 2 ELSE 1))
Historical == Pay(Start(2),2,1).state
Peer(k) == IF k = 1 THEN direct ELSE Historical
Ticket == [owner |-> "alice", key |-> 7, asset |-> 0, amount |-> 10000,
           fee |-> 1000, created |-> 2, expiry |-> 3]
Init ==
    /\ app = [ticket |-> <<>>, posted |-> {}, consumed |-> {},
              wallet |-> <<0,0>>, ordinary |-> 0, exits |-> {}, room |-> 7]
    /\ direct = Start(1) /\ now = 2 /\ waiting = FALSE /\ paused = FALSE /\ event = "begin"
Reserved == app.ticket # <<>>
Pending == Reserved /\ 1 \notin app.posted
Funded == Len(direct.history) = 1
Ordinary == app.ordinary < 2
Prepare(who,key,amount) ==
    LET legal == who = "alice" /\ key = 7 /\ amount = 10000
        expected == legal /\ ~Reserved /\ Ordinary /\ ~paused /\ now = 2
        accept == (legal \/ Fault = "permission") /\ ~Reserved /\ Ordinary /\ ~paused /\ now = 2
        next == [app EXCEPT !.ticket = <<Ticket>>, !.ordinary = @ + 1, !.room = @ - 1]
    IN /\ app' = IF accept THEN next ELSE app
       /\ event' = IF ~expected /\ app' # app THEN "badFrame"
                   ELSE IF expected THEN "prepared"
                   ELSE IF ~legal THEN IF who # "alice" THEN "denied"
                                         ELSE IF key = 0 THEN "zeroKey" ELSE "conflict" ELSE IF Reserved THEN "repeat" ELSE "blocked"
       /\ UNCHANGED <<direct, paused, now, waiting>>
Cancel ==
    /\ Pending
    /\ app' = IF Fault = "cancel" THEN [app EXCEPT !.ticket = <<>>] ELSE app
    /\ event' = IF app' # app THEN "badFrame" ELSE "notCancellable"
    /\ UNCHANGED <<direct, paused, now, waiting>>
WalletSend ==
    /\ Pending
    /\ LET r == Pay(direct,1,now)
           enabled == now < app.ticket[1].expiry \/ Fault = "latePay"
       IN /\ direct' = IF enabled THEN r.state ELSE direct
          /\ event' = IF now >= 3 THEN IF direct' # direct THEN "badFrame" ELSE "tooLate"
                      ELSE IF r.status = "Duplicate" THEN "ledgerRetry" ELSE "sent"
    /\ UNCHANGED <<app, paused, now, waiting>>
Pause ==
    /\ ~paused /\ paused' = TRUE /\ event' = "paused"
    /\ UNCHANGED <<app,direct,now,waiting>>
Expire ==
    /\ now = 2 /\ now' = 3 /\ event' = "expired"
    /\ UNCHANGED <<app,direct,paused,waiting>>
BeginRead ==
    /\ Funded /\ Pending /\ ~waiting
    /\ waiting' = TRUE /\ event' = "reading"
    /\ UNCHANGED <<app,direct,paused,now>>

\* Other customers can consume the rest of the ordinary allocation.
\* Four final withdrawal records are dedicated to different owner/asset pairs.
Crowd ==
    /\ Ordinary /\ ~paused
    /\ app' = [app EXCEPT !.ordinary = @ + 1, !.room = @ - 1]
    /\ event' = "crowd" /\ UNCHANGED <<direct, paused, now, waiting>>
Exit(x) ==
    /\ ~Ordinary
    /\ LET allowed == x \notin app.exits \/ Fault = "repeatExit"
       IN /\ app' = IF allowed THEN [app EXCEPT !.exits = @ \cup {x}, !.room = @ - 1] ELSE app
          /\ event' = IF allowed THEN "exit" ELSE "exitRefused"
    /\ UNCHANGED <<direct, paused, now, waiting>>

\* The response comes from the configured ledger. The caller only supplies
\* a block index. A stale response means a failed recheck of the binding,
\* independent of how long ago the legitimate transfer was executed.
Read(k) ==
    LET tx == Peer(k).history[1]
    IN [valid |-> TRUE, ledger |-> k, asset |-> k-1, index |-> 0,
        payer |-> L!Account(tx.caller,tx.arg.sub), recipient |-> tx.arg.to,
        amount |-> tx.arg.amount, fee |-> tx.arg.fee, created |-> tx.arg.created,
        memo |-> tx.arg.memo, spender |-> L!None, op |-> tx.arg.op]
Matches(k,b) ==
    /\ b.valid \/ (Fault = "stale" /\ k = 1)
    /\ b.ledger = k /\ b.asset = k-1 /\ b.index = 0
    /\ b.payer = Payer(k) /\ b.recipient = Vault /\ b.op = "transfer"
    /\ b.amount = Amount[k] /\ (b.fee = Fee[k] \/ (Fault = "fee" /\ k = 1))
    /\ b.memo = 7 /\ (b.spender = L!None \/ (Fault = "spender" /\ k = 1))
    /\ b.created > 0
    /\ IF k = 1 THEN Reserved /\ (b.created = app.ticket[1].created \/ Fault = "date")
                  ELSE TRUE
Claimable(k,who,b,seen) ==
    /\ who = Owner[k] /\ Matches(k,b)
    /\ <<b.ledger,b.index>> \notin seen \/ (Fault = "reuse" /\ k = 1)
    /\ IF k = 1 THEN (Fault # "gate" \/ (~paused /\ now < 3))
                     /\ (Fault # "full" \/ Ordinary) /\ app.room > 0
                  ELSE Ordinary \/ Fault = "fallback"
Claim(k,who,stale,trap,delayed) ==
    /\ k = 2 \/ Funded
    /\ delayed => waiting /\ 1 \in app.posted
    /\ LET b == [Read(k) EXCEPT !.valid = ~stale]
           replay == k \in app.posted
           ok == IF replay THEN Fault = "double" \/ (delayed /\ Fault = "late")
                 ELSE Claimable(k,who,b,app.consumed)
           candidate == [app EXCEPT !.posted = @ \cup {k},
                                    !.consumed = @ \cup {<<b.ledger,b.index>>},
                                    !.wallet[k] = @ + b.amount,
                                    !.ordinary = IF k = 1 THEN @ ELSE @ + 1,
                                    !.room = @ - 1]
           expected == who = Owner[k] /\ ~stale /\ ~replay /\ ~trap /\ (k = 1 \/ Ordinary)
       IN /\ app' = IC!Commit(app,candidate,ok /\ (~trap \/ Fault = "trap"),TRUE)
          /\ waiting' = IF delayed THEN FALSE ELSE waiting
          /\ event' = CASE expected # (app' # app) -> "badFrame"
                        [] delayed -> "delayed"
                        [] k = 2 -> IF ~ok /\ ~replay /\ ~stale /\ who = "bob" THEN "noRoom" ELSE "other"
                        [] who # Owner[k] -> "foreign"
                        [] stale -> "stale"
                        [] replay -> "replay"
                        [] ~ok -> "noRoom"
                        [] trap -> "rollback"
                        [] OTHER -> "credited"
    /\ UNCHANGED <<direct, paused, now>>

Next ==
    \/ \E who \in {"alice","anonymous","controller"}, key \in {0,7}, amount \in {10000,10001} :
           Prepare(who,key,amount)
    \/ WalletSend \/ BeginRead \/ Expire \/ Pause \/ Cancel \/ Crowd
    \/ \E x \in Exits : Exit(x)
    \/ \E k \in Owners :
        \/ \E trap \in BOOLEAN : Claim(k,Owner[k],FALSE,trap,FALSE)
        \/ Claim(k,Owner[k],TRUE,FALSE,FALSE)
        \/ Claim(k,"other",FALSE,FALSE,FALSE)
    \/ Claim(1,"alice",FALSE,FALSE,TRUE)
    \/ UNCHANGED vars

\* Exercise the evidence predicate for every single-field mismatch. A
\* pre-consumed block probes the independent global guard even if the
\* owner-key decision cache has no receipt. Neither probe changes state.
RejectMismatches(k) ==
    LET good == Read(k)
        wrong == {[good EXCEPT !.valid = FALSE], [good EXCEPT !.ledger = 3],
                  [good EXCEPT !.asset = 2], [good EXCEPT !.index = 1],
                  [good EXCEPT !.payer = Vault], [good EXCEPT !.recipient = Payer(k)],
                  [good EXCEPT !.amount = @ + 1], [good EXCEPT !.fee = L!None],
                  [good EXCEPT !.created = 0], [good EXCEPT !.memo = 8],
                  [good EXCEPT !.spender = 9], [good EXCEPT !.op = "transferFrom"]}
    IN /\ \A bad \in wrong : ~Matches(k,bad)
       /\ (k = 1 => ~Matches(1,[good EXCEPT !.created = 1]))
       /\ ~Claimable(k,Owner[k],good,{<<k,0>>})

PushSafety ==
    /\ event # "badFrame"
    /\ app.ordinary \in 0..2
    /\ app.ordinary >= (IF Reserved THEN 1 ELSE 0) + (IF 2 \in app.posted THEN 1 ELSE 0)
    /\ app.room + app.ordinary + Cardinality(app.exits) + (IF 1 \in app.posted THEN 1 ELSE 0) = 7
    /\ app.room >= Cardinality(Exits \ app.exits) + (IF Pending THEN 1 ELSE 0)
    /\ Reserved => app.ticket = <<[owner |-> "alice", key |-> 7, asset |-> 0,
                       amount |-> 10000, fee |-> 1000, created |-> 2, expiry |-> 3]>>
    /\ Funded => Reserved
    /\ 1 \in app.posted => Funded
    /\ app.consumed = {<<k,0>> : k \in app.posted}
    /\ \A k \in Owners :
        /\ app.wallet[k] = (IF k \in app.posted THEN Amount[k] ELSE 0)
        /\ app.wallet[k] <= Peer(k).balances[L!Key(Vault)]
        /\ Len(Peer(k).history) <= 1
        /\ Peer(k).balances[L!Key(Payer(k))] + Peer(k).balances[L!Key(Vault)]
               + Len(Peer(k).history)*Fee[k] = Amount[k]+Fee[k]
        /\ Len(Peer(k).history) > 0 => RejectMismatches(k)

NeverLateResponse == ~(event = "delayed" /\ app.wallet[1] = 10000)
NeverTooLate == ~(event = "tooLate" /\ Pending /\ ~Funded)
NeverConflict == ~(event = "conflict" /\ Reserved)
NeverZeroKey == ~(event = "zeroKey" /\ ~Reserved)
NeverPrepareRetry == ~(event = "repeat" /\ Pending /\ app.ordinary = 1)
NeverAfter == ~(event = "credited" /\ paused /\ now = 3 /\ 1 \in app.posted /\ app.exits = Exits)
NeverRetry == ~(event = "ledgerRetry" /\ Funded /\ Pending)
NeverUnsent == ~(event = "notCancellable" /\ now = 3 /\ Pending /\ ~Funded)
NeverNoCancel == ~(event = "notCancellable" /\ Funded /\ Pending)
NeverDenied == ~(event = "denied" /\ ~Reserved)
NeverStale == ~(event = "stale" /\ Funded /\ Pending)
NeverRepeated == ~(event = "replay" /\ 1 \in app.posted /\ app.wallet[1] = 10000)
NeverForeign == ~(event = "foreign" /\ Funded /\ Pending)
NeverBoth == ~(app.posted = Owners /\ app.consumed = {<<1,0>>, <<2,0>>})
NeverFallbackFull == ~(event = "noRoom" /\ ~Ordinary /\ 2 \notin app.posted)
NeverExit == ~(event = "exitRefused" /\ Cardinality(app.exits) = 3 /\ Pending)
NeverRollback == ~(event = "rollback" /\ Funded /\ Pending)
============================================================================
