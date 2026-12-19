----------------------------- MODULE Receipts -----------------------------
EXTENDS Integers, Sequences, FiniteSets
L == INSTANCE ICRCLedger
H == INSTANCE ICRCHistory
IC == INSTANCE ICRules
CONSTANT SplitCheckpoint
VARIABLES ledger, book, restart, event
vars == <<ledger, book, restart, event>>

\* J17/J18. Two dispatched payouts share a ledger, recipient and amount.
\* Each numeric memo represents a unique durable operation and leg key.
Legs == {7, 8}
Asset == "X"
Pool == L!Account("Pool", L!None)
Staged == L!Account("Pool", 5)
Wallet == L!Account("Ada", 3)
Policy == L!Policy(1, 2, 0, TRUE)
Payment(k) == L!Transfer(Pool.sub, Wallet, 1, 1, k, 0)
Request(k) == [caller |-> Pool.owner, arg |-> Payment(k)]
Start == L!Start([a \in {L!Key(Pool), L!Key(Staged), L!Key(Wallet)} |->
                    CASE a = L!Key(Pool) -> 4 [] a = L!Key(Staged) -> 2 [] OTHER -> 0])
Decoy == L!Apply(Start, Policy, 0, Pool.owner, [Payment(7) EXCEPT !.sub = Staged.sub]).state
Foreign == L!Apply(Start, Policy, 0, Pool.owner, Payment(7)).state
Open == [phase |-> "InFlight", held |-> 2, delivered |-> 0, receipt |-> <<>>]
Init ==
    /\ ledger \in {Start, Decoy}
    /\ book = [cursor |-> [count |-> 0, hash |-> <<>>], legs |-> [k \in Legs |-> Open]]
    /\ restart = 0 /\ event = "Initial"

\* Either call may land first, even after its timeout. Success appends a
\* zero-based receipt at the peer and changes no local reservation.
Peer(k) ==
    LET result == L!Apply(ledger, Policy, 0, Pool.owner, Payment(k))
    IN /\ result.status = "Ok" /\ ledger' = result.state
       /\ event' = "Paid" /\ UNCHANGED <<book, restart>>
Timeout(k) ==
    /\ book.legs[k].phase = "InFlight"
    /\ book' = [book EXCEPT !.legs[k].phase = "Unknown"]
    /\ event' = "Timeout" /\ UNCHANGED <<ledger, restart>>

\* A trusted receipt carries its ledger, global index and raw request,
\* including caller, method, both subaccounts, fee, amount, memo and time.
Evidence(asset, i, tx) == [id |-> <<asset, i>>, tx |-> tx]
Matches(k, e) == e.id[1] = Asset /\ e.tx = Request(k)
Bind(k, e) ==
    IF /\ Matches(k, e) /\ book.legs[k].phase \in {"InFlight", "Unknown"}
       /\ \A m \in Legs : book.legs[m].receipt # e.id
    THEN [book EXCEPT !.legs[k].phase = "Delivered", !.legs[k].held = @ - 2,
                      !.legs[k].delivered = @ + 2, !.legs[k].receipt = e.id]
    ELSE book

\* Route genuine responses to either intent. Wrong attribution, repeated
\* callbacks and a receipt at the same height on another ledger all race.
Observed == {Evidence(Asset, j-1, ledger.history[j]) : j \in DOMAIN ledger.history}
            \cup {Evidence("Y", 0, Foreign.history[1])}
Callback(k) ==
    /\ \E e \in Observed :
        /\ book' = Bind(k, e)
        /\ event' = IF e.tx.arg.memo # k THEN
                       IF e.id[1] = Asset /\ e.tx.arg.sub = Pool.sub THEN "WrongLeg" ELSE "Other"
                    ELSE IF e.id[1] # Asset THEN "Foreign"
                    ELSE IF e.tx.arg.sub # Pool.sub THEN "Lookalike"
                    ELSE IF book.legs[k].phase = "Delivered" THEN "Replay"
                    ELSE "Callback"
    /\ UNCHANGED <<ledger, restart>>

\* Model one verified prefix extension at a time. An authenticated tip
\* commits a sequence of typed requests. The digest is symbolic.
Digest(b) == Append(b.phash, b.value)
Valid(b) == b.value.arg.op = "transfer"
Prefix(n) == SubSeq(ledger.history, 1, n)
Verified(i) ==
    LET cert == [ledger |-> Asset, authentic |-> TRUE, fresh |-> TRUE,
                 last_block_index |-> i, last_block_hash |-> Prefix(i+1)]
        pinned == H!Pin(H!Reader(book.cursor), Asset, cert)
        block == [value |-> ledger.history[i+1], phash |-> Prefix(i)]
    IN H!Finish(H!Present(pinned, i, block, Digest, Valid))

\* A crash on a matching batch must preserve the previous checkpoint.
\* Restart marks live calls unknown. Previously committed evidence survives.
AfterCrash(b) ==
    [b EXCEPT !.legs = [k \in Legs |-> IF b.legs[k].phase = "InFlight"
                                        THEN [b.legs[k] EXCEPT !.phase = "Unknown"]
                                        ELSE b.legs[k]]]
Scan ==
    /\ book.cursor.count < Len(ledger.history)
    /\ LET i == book.cursor.count
           batch == Verified(i)
           e == Evidence(Asset, i, batch.batch[1].value)
           found == {k \in Legs : Matches(k, e)}
           k == IF found = {} THEN 0 ELSE CHOOSE m \in found : TRUE
           saved == IF k = 0 THEN book ELSE Bind(k, e)
           proposed == [saved EXCEPT !.cursor = batch.checkpoint]
       IN /\ Len(batch.batch) = 1
          /\ \E ok \in BOOLEAN :
              /\ ok \/ (restart = 0 /\ saved # book)
              /\ LET prior == IF SplitCheckpoint THEN [book EXCEPT !.cursor = batch.checkpoint]
                              ELSE book
                     committed == IC!Commit(prior, proposed, ok, TRUE)
                 IN book' = IF ok THEN committed ELSE AfterCrash(committed)
              /\ restart' = IF ok THEN restart ELSE k
              /\ event' = IF ~ok THEN "Interrupted"
                          ELSE IF saved = book THEN "Skipped"
                          ELSE IF book.legs[k].phase = "InFlight" THEN "InFlightScan"
                          ELSE "Recovered"
    /\ UNCHANGED ledger

Next == Scan \/ (\E k \in Legs : Peer(k) \/ Timeout(k) \/ Callback(k)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Check the recorded attribution against the peer independently of Bind.
Paid(k) == \E j \in DOMAIN ledger.history : ledger.history[j] = Request(k)
Pending == {k \in Legs : Paid(k) /\ book.legs[k].phase # "Delivered"}
SafeReceipts ==
    /\ book.cursor.count <= Len(ledger.history)
    /\ book.cursor.hash = Prefix(book.cursor.count)
    /\ ledger.balances[L!Key(Pool)] + 2 * Cardinality(Pending) =
       book.legs[7].held + book.legs[8].held
    /\ (book.legs[7].receipt # <<>> => book.legs[7].receipt # book.legs[8].receipt)
    /\ \A k \in Legs :
        LET r == book.legs[k] IN
        /\ r.held + r.delivered = 2
        /\ r.delivered = (IF r.phase = "Delivered" THEN 2 ELSE 0)
        /\ IF r.phase = "Delivered"
           THEN \E j \in DOMAIN ledger.history :
                ledger.history[j] = Request(k) /\ r.receipt = <<Asset, j-1>>
           ELSE r.receipt = <<>>
        /\ \A j \in 1..book.cursor.count :
             ledger.history[j] = Request(k) => r.receipt = <<Asset, j-1>>

NeverInFlightZero == ~(event = "InFlightScan" /\ book.cursor.count = 1
                       /\ book.legs[7].receipt = <<Asset, 0>>)
NeverWrongLeg == ~(event = "WrongLeg" /\ Paid(7) /\ ~Paid(8) /\ book.legs[8].held = 2)
NeverLookalike == ~(event = "Lookalike" /\ book.legs[7].held = 2 /\ ~Paid(7))
NeverForeign == ~(event = "Foreign" /\ book.legs[7].held = 2 /\ ~Paid(7))
NeverRecovered == ~(restart = 7 /\ event = "Recovered" /\ book.cursor.count = 1
                    /\ book.legs[7].receipt = <<Asset, 0>>)
NeverReplay == ~(restart = 8 /\ event = "Replay" /\ book.cursor.count = 1
                 /\ book.legs[7].receipt = <<Asset, 0>> /\ book.legs[8].held = 2)
NeverBoth == ~(book.legs[8].receipt = <<Asset, 0>> /\ book.legs[7].receipt = <<Asset, 1>>)
============================================================================
