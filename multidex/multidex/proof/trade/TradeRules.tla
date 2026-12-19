--------------------------- MODULE TradeRules ---------------------------
EXTENDS Naturals
LOCAL R == INSTANCE Rechain

\* Fixture from MULTIDEX §1.2. One SOL per lot, quote in 0.001 ICPUSD.
Qty == 2
Limit == 101000
Ask == 100000
\* Ordered time classes, not elapsed half-seconds. At(s) represents
\* exactly s seconds and At(s)-1 represents one nanosecond before it.
At(s) == 2 * s
Fee(gross, tenthBps) == (gross * tenthBps) \div 100000
Hold == Qty * Limit + ((Qty * Limit * 100 + 99999) \div 100000)
Owners == <<"orders", "accounts">>
Initial ==
    [orders |-> [phase |-> "new", ask |-> 1, pulled |-> 0, open |-> 0,
                 filled |-> 0, cancelled |-> 0, via |-> "none", stamp |-> 0,
                 age |-> 0, releaseId |-> 0, deadline |-> 0, expired |-> 0],
     accounts |-> [buyer |-> 250000, seller |-> 0, vault |-> 0, treasury |-> 0,
                   buyerSOL |-> 0, sellerSOL |-> 1, held |-> 0],
     other |-> 7]

\* The router binds maker quantity and time before dispatch. The order
\* owner rechecks the supplied quantity against its own live ask.
Book(o, a) ==
    CASE a.op = "place" ->
            IF a.by # "buyer" THEN R!Refuse("foreign")
            ELSE IF o.phase # "new" THEN R!Refuse("duplicate")
            ELSE R!Accept([o EXCEPT !.phase = "sealed", !.deadline = a.deadline])
      [] a.op = "pull" ->
            IF a.by # "seller" \/ o.ask = 0 THEN R!Refuse("absent")
            ELSE R!Accept([o EXCEPT !.ask = 0, !.pulled = 1])
      [] a.op = "cancel" ->
            IF a.by # "buyer" THEN R!Refuse("foreign")
            ELSE IF a.handle # 1 /\ (o.releaseId = 0 \/ a.handle # o.releaseId)
                 THEN R!Refuse("missing")
            ELSE IF o.phase \notin {"sealed", "resting"} THEN R!Refuse("closed")
            ELSE IF o.phase = "sealed" /\
                    (a.age < At(3) \/ (a.active /\ a.age < At(15))) THEN R!Refuse("locked")
            ELSE R!Accept([o EXCEPT !.phase = "cancelled", !.open = 0,
                                     !.cancelled = Qty - o.filled])
      [] a.op = "expire" ->
            IF o.phase # "sealed" \/ o.deadline = 0 \/ a.age < o.deadline
            THEN R!Refuse("not due")
            ELSE R!Accept([o EXCEPT !.phase = "expired", !.expired = Qty, !.age = a.age])
      [] a.op \in {"fresh", "fallback"} ->
            IF o.phase # "sealed" \/ a.qty # o.ask \/ Ask > Limit
               \/ (o.deadline # 0 /\ a.age >= o.deadline)
            THEN R!Refuse("stale plan")
            ELSE R!Accept([o EXCEPT !.phase = "resting", !.open = Qty - a.qty,
                                     !.filled = a.qty, !.ask = 0, !.releaseId = 2,
                                     !.via = a.op, !.stamp = a.stamp, !.age = a.age])

Ledger(m, a) ==
    CASE a.op = "place" ->
            IF m.buyer < m.held + Hold THEN R!Refuse("funds")
            ELSE R!Accept([m EXCEPT !.held = Hold])
      [] a.op = "pull" -> R!Accept(m)
      [] a.op \in {"cancel", "expire"} -> R!Accept([m EXCEPT !.held = 0])
      [] a.op \in {"fresh", "fallback"} ->
            LET gross == a.qty * Ask
                taker == Fee(gross, 100)
                maker == Fee(gross, 50)
                lp == (taker + maker) \div 2
            IN IF gross + taker > m.held \/ a.qty > m.sellerSOL
               THEN R!Refuse("funds")
               ELSE R!Accept([m EXCEPT !.held = 0, !.buyer = @ - (gross + taker),
                              !.seller = @ + (gross - maker), !.vault = @ + lp,
                              !.treasury = @ + (taker + maker - lp),
                              !.buyerSOL = @ + a.qty, !.sellerSOL = @ - a.qty])

Reduce(owner, mine, action) ==
    CASE owner = "orders" -> Book(mine, action)
      [] owner = "accounts" -> Ledger(mine, action)
=========================================================================
