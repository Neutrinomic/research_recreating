--------------------------- MODULE WalletHolds ----------------------------
EXTENDS Naturals, Sequences, FiniteSets
R == INSTANCE Rechain
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES chain, note
vars == <<chain, note>>

\* Prices and balances in milli-ICPUSD. One SOL per bid.
Ids == 1..2
Cap == <<101000, 102000>>
Hold(i) == Cap[i] + ((Cap[i] * 10 + 9999) \div 10000)
Gross == 100000
Fee(bps) == (Gross * bps) \div 10000
Draw == <<240000, 36797, 50000>>
Owners == <<"receipts", "wallet">>
Initial ==
    [receipts |-> [bids |-> <<"new","new">>, drawn |-> {}],
     wallet |-> [cash |-> 240000, holds |-> <<0,0>>, reserved |-> 0,
                 buyerSOL |-> 0, sellerSOL |-> 2, seller |-> 0,
                 treasury |-> 0, vault |-> 0, withdrawn |-> 0]]
Init == chain = R!Start(Initial) /\ note = "idle"

\* Key = (op,id). The caller, season and payload are fixed for each key.
Receipt(r, a) ==
    LET i == a.id
    IN IF a.op = "draw"
       THEN IF i \in r.drawn THEN R!Refuse("duplicate")
            ELSE R!Accept([r EXCEPT !.drawn = @ \cup {i}])
       ELSE IF a.op = "place"
       THEN IF r.bids[i] # "new" THEN R!Refuse("duplicate")
            ELSE R!Accept([r EXCEPT !.bids[i] = "held"])
       ELSE IF r.bids[i] # "held" THEN R!Refuse("inactive")
            ELSE R!Accept([r EXCEPT !.bids[i] = IF a.op = "fill" THEN "filled" ELSE "cancelled"])

Ledger(w, a) ==
    LET i == a.id
        free == w.cash - w.reserved
    IN CASE a.op = "draw" ->
            IF Draw[i] > (IF Fault = "gross" THEN w.cash ELSE free)
            THEN R!Refuse("funds")
            ELSE R!Accept([w EXCEPT !.cash = @ - Draw[i], !.withdrawn = @ + Draw[i]])
      [] a.op = "place" ->
            IF Hold(i) > free THEN R!Refuse("funds")
            ELSE R!Accept([w EXCEPT !.holds[i] = Hold(i), !.reserved = @ + Hold(i)])
      [] OTHER ->
            LET released == [w EXCEPT !.holds[i] = 0, !.reserved = @ - w.holds[i]]
                cost == Gross + Fee(10)
                fees == Fee(10) + Fee(5)
                lp == fees \div 2
            IN IF a.op = "cancel"
               THEN R!Accept(IF Fault = "clear" THEN [released EXCEPT !.reserved = 0] ELSE released)
               ELSE IF cost > w.holds[i] \/ w.sellerSOL = 0 THEN R!Refuse("funds")
               ELSE R!Accept([released EXCEPT !.cash = @ - cost, !.seller = @ + (Gross - Fee(5)),
                                  !.buyerSOL = @ + 1, !.sellerSOL = @ - 1,
                                  !.vault = @ + lp, !.treasury = @ + (fees - lp)])

Reduce(owner, mine, a) ==
    IF owner = "receipts" THEN Receipt(mine, a) ELSE Ledger(mine, a)

B == chain.memory.receipts.bids
D == chain.memory.receipts.drawn
W == chain.memory.wallet
Both == B = <<"held","held">>

\* The venue supplies an eligible fill or a cancellable staged bid.
\* A trapped fill rolls back the proposed writes together with the history.
Turn(op, i, trap) ==
    LET a == [op |-> op, id |-> i]
        p == R!Dispatch(chain, Owners, a, Reduce, TRUE, FALSE)
    IN /\ ~trap \/ p.kind = "commit"
       /\ chain' = IC!Commit(chain, p.state, ~trap, TRUE)
       /\ note' = CASE trap -> "rollback"
               [] p.reason = "funds" /\ op = "place" -> "shortBid"
               [] p.reason = "funds" /\ op = "draw" /\ i = 1 /\ Both /\ D = {} -> "fullRefused"
               [] p.kind = "commit" /\ op = "draw" /\ i = 2 /\ note = "fullRefused" -> "exact"
               [] p.reason = "duplicate" /\ op = "draw" -> "drawReplay"
               [] p.reason = "duplicate" /\ op = "place" /\ B[i] = "cancelled" -> "cancelReplay"
               [] p.reason = "inactive" /\ op = "fill" /\ B[i] = "filled" -> "fillReplay"
               [] OTHER -> "idle"

Next ==
    \/ \E i \in Ids, op \in {"place","cancel","fill"} : Turn(op, i, FALSE)
    \/ \E i \in DOMAIN Draw : Turn("draw", i, FALSE)
    \/ \E i \in Ids : Turn("fill", i, TRUE)
Spec == Init /\ [][Next]_vars

\* Independent expected amounts. Check individual locks as well as the
\* aggregate. Counting committed keys catches even a zero-net replay.
Is(x) == IF x THEN 1 ELSE 0
WalletSafety ==
    LET n == Cardinality({i \in Ids : B[i] = "filled"})
        events == {chain.history[k] : k \in DOMAIN chain.history}
    IN /\ W.holds = <<101101 * Is(B[1] = "held"), 102102 * Is(B[2] = "held")>>
       /\ W.reserved = W.holds[1] + W.holds[2] /\ W.reserved <= W.cash /\ W.cash \in 0..240000
       /\ W.withdrawn = 240000 * Is(1 \in D) + 36797 * Is(2 \in D) + 50000 * Is(3 \in D)
       /\ W.cash + W.withdrawn + 100100 * n = 240000
       /\ <<W.seller,W.vault,W.treasury>> = <<99950*n,75*n,75*n>>
       /\ W.cash + W.seller + W.vault + W.treasury + W.withdrawn = 240000
       /\ W.buyerSOL = n /\ W.buyerSOL + W.sellerSOL = 2
       /\ Cardinality(events) = Len(chain.history)
       /\ R!Replays(Initial, Owners, Reduce, chain)

NeverExact == ~(Both /\ note = "exact" /\ W.cash = W.reserved /\ D = {2})
NeverShortBid == ~(note = "shortBid" /\ D = {3} /\ B = <<"held","new">>)
PlacedBothFirst ==
    IF Len(chain.history) < 2 THEN FALSE
    ELSE chain.history[1].op = "place" /\ chain.history[2].op = "place"
NeverCancelRetry == ~(PlacedBothFirst /\ B = <<"cancelled","held">> /\ D = {3} /\ note = "cancelReplay")
NeverTwoFills ==
    ~(PlacedBothFirst /\ B = <<"filled","filled">> /\ D = {2} /\ W.cash = 3003
      /\ note = "fillReplay" /\ chain.history[3].op = "draw")
NeverDrawRetry == ~(B = <<"cancelled","filled">> /\ D = {2,3} /\ note = "drawReplay")
NeverRetryAfterSpend == ~(W.cash = 3003 /\ W.withdrawn = 36797 /\ note = "drawReplay")
NeverBothRolledBack == ~(Both /\ note = "rollback" /\ W.reserved = 203203 /\ Len(chain.history) = 2)
===========================================================================
