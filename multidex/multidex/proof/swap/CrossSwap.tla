--------------------------- MODULE CrossSwap ---------------------------
EXTENDS Naturals, Sequences
IC == INSTANCE ICRules
R == INSTANCE Rechain

CONSTANT Fault
VARIABLES consent, market, phase, chain
vars == <<consent, market, phase, chain>>
\* Two whole SOL to ICP, with micro-ICPUSD accounting. Each leg has
\* one external L0 maker. A high ask still passes the price-limit check.
Modes == {"fok", "partial", "cashFallback"}
Preview == [bid |-> 2, ask |-> 2, live |-> TRUE, high |-> FALSE]
Owners == <<"ticket", "balances">>
Initial ==
    [ticket |-> <<>>,
     balances |-> [sol |-> 2, heldSol |-> 2, icp |-> 0,
                   cash |-> 25000000, heldCash |-> 20000000,
                   bidSol |-> 0, bidCash |-> 250000000,
                   askIcp |-> 2, askCash |-> 0, vault |-> 0, treasury |-> 0]]
Start == R!Start(Initial)
Init ==
    /\ consent \in {[mode |-> m, minimum |-> n] : m \in Modes, n \in 1..2}
    /\ consent.mode = "fok" => consent.minimum = 2
    /\ phase = "staged" /\ market = Preview /\ chain = Start

\* Consent is fixed before the book changes. An expired ask may still
\* contribute to displayed depth. It cannot deliver destination lots.
Recheck ==
    /\ phase = "staged" /\ phase' = "ready"
    /\ market' \in [bid : 0..2, ask : 0..2, live : BOOLEAN, high : BOOLEAN]
    /\ UNCHANGED <<consent, chain>>

Min(a,b) == IF a <= b THEN a ELSE b
Leg(n, price) ==
    LET g == price*n
    IN [lots |-> n, gross |-> g, taker |-> g \div 1000, maker |-> g \div 2000]
Net(s) == s.gross - s.taker
Spend(b) == b.gross + b.taker
Fees(leg) == leg.maker + leg.taker
Proceeds(n) == LET s == Leg(n, 100100000)
               IN IF Fault = "gross" THEN s.gross ELSE Net(s)

\* Maximize actual destination within the net fresh budget. Minimize
\* whole source lots required. The cash alternative needs advance consent.
Plan(c,m) ==
    LET px == IF m.high THEN 100000000 ELSE 99900000
        cost == Spend(Leg(1,px))
        affordable == Proceeds(m.bid) \div cost
        got == IF m.live THEN Min(m.ask,affordable) ELSE 0
        floor == IF Fault = "lower" /\ c.mode # "fok" THEN 1 ELSE c.minimum
        allowed == IF c.mode = "fok"
                   THEN got = 2 \/ (Fault = "partialFok" /\ got = 1)
                   ELSE got >= floor
        cash == m.ask > 0 /\ got = 0 /\ m.bid > 0 /\ c.mode # "fok" /\
                (c.mode = "cashFallback" \/ Fault = "noConsent")
        sold == IF cash THEN m.bid ELSE IF ~allowed THEN 0
                ELSE IF got*cost <= Proceeds(1) THEN 1 ELSE 2
        sell == Leg(sold,100100000)
        buy == Leg(IF allowed THEN got ELSE 0,px)
    IN [confirmed |-> c, snapshot |-> m, sell |-> sell, buy |-> buy,
        status |-> CASE sold = 0 -> "declined" [] cash -> "quoteOnly"
                      [] got = 2 -> "complete" [] OTHER -> "partial"]

Ledger(b,a) ==
    LET s == a.sell
        d == a.buy
        fees == Fees(s)+Fees(d)
        lp == (Fees(s) \div 2)+(Fees(d) \div 2)
    IN R!Accept([b EXCEPT !.sol = @ - s.lots, !.heldSol = 0,
                 !.bidSol = @ + s.lots, !.bidCash = @ - (s.gross+s.maker),
                 !.icp = @ + d.lots, !.askIcp = @ - d.lots,
                 !.askCash = @ + (d.gross-d.maker),
                 !.cash = (@ + Net(s)) - Spend(d),
                 !.vault = @ + lp, !.treasury = @ + (fees-lp)])
Reduce(owner,b,a) ==
    IF owner = "ticket"
    THEN IF Len(b) = 0 THEN R!Accept(<<a>>) ELSE R!Refuse("decided")
    ELSE Ledger(b,a)
Propose(m) == R!Dispatch(chain, Owners, Plan(consent,m), Reduce, TRUE, FALSE)
Trap ==
    /\ phase = "ready" /\ phase' = "trapped"
    /\ chain' = IC!Commit(chain, Propose(market).state, Fault = "trap" /\ market = Preview, TRUE)
    /\ UNCHANGED <<consent, market>>
Settle ==
    /\ phase \in {"ready","trapped"} /\ phase' = "decided"
    /\ chain' = IC!Commit(chain, Propose(market).state, TRUE, TRUE)
    /\ UNCHANGED <<consent, market>>
\* A repeat after the preview depth has returned cannot reopen a ticket,
\* even if the first decision declined every fill.
Repeat ==
    /\ phase = "decided" /\ phase' = "retried"
    /\ chain' = Propose(Preview).state
    /\ UNCHANGED <<consent, market>>
Next == Recheck \/ Trap \/ Settle \/ Repeat \/ (phase = "retried" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

\* Independent table. A cheap destination lot costs exactly the net of
\* one source lot. A high one needs both, and two high lots never fit.
Expected ==
    LET n == IF ~market.live \/ market.bid = 0 \/ market.ask = 0 THEN 0
             ELSE IF market.high THEN (IF market.bid = 2 THEN 1 ELSE 0)
             ELSE IF market.bid = 2 /\ market.ask = 2 THEN 2 ELSE 1
    IN CASE n = 2 -> <<2,2,"complete">>
         [] n = 1 /\ consent.minimum = 1 ->
            <<IF market.high THEN 2 ELSE 1,1,"partial">>
         [] n = 0 /\ consent.mode = "cashFallback" /\ market.bid > 0 /\ market.ask > 0 ->
            <<market.bid,0,"quoteOnly">>
         [] OTHER -> <<0,0,"declined">>

B == chain.memory.balances
Done == phase \in {"decided","retried"}
ExactDecision ==
    LET a == chain.memory.ticket[1]
        s == a.sell.lots
        d == a.buy.lots
        g == IF market.high THEN 100000000 ELSE 99900000
        tf == IF market.high THEN 100000 ELSE 99900
        mf == IF market.high THEN 50000 ELSE 49950
        credit == 99999900*s
        debit == (g+tf)*d
        share == 75075*s + (IF market.high THEN 75000 ELSE 74925)*d
    IN /\ a.confirmed = consent /\ a.snapshot = market
       /\ <<s,d,a.status>> = Expected
       /\ s \in 0..market.bid /\ d \in 0..market.ask /\ (d > 0 => market.live)
       /\ <<a.sell.gross,a.sell.taker,a.sell.maker>> = <<100100000*s,100100*s,50050*s>>
       /\ <<a.buy.gross,a.buy.taker,a.buy.maker>> = <<g*d,tf*d,mf*d>>
       /\ debit <= credit /\ B.cash >= 25000000 /\ B.cash + debit = 25000000 + credit
       /\ B.heldCash = 20000000 /\ B.heldSol = 0
       /\ B.sol+s = 2 /\ B.bidSol = s /\ B.icp = d /\ B.askIcp+d = 2
       /\ B.bidCash + 100150050*s = 250000000 /\ B.askCash = (g-mf)*d
       /\ B.vault = share /\ B.treasury = share
       /\ B.cash + B.bidCash + B.askCash + B.vault + B.treasury = 275000000
SwapSafety ==
    IF ~Done THEN chain = Start
    ELSE /\ Len(chain.history) = 1 /\ chain.history = chain.memory.ticket
         /\ ExactDecision /\ R!Replays(Initial, Owners, Reduce, chain)

NeverFull == ~(Done /\ consent.mode = "fok" /\ B.icp = 2 /\ B.cash = 25000000)
NeverTooThin == ~(Done /\ consent.mode = "fok" /\ market.bid = 2 /\ market.live
                   /\ market.ask = 1 /\ ~market.high /\ B.sol = 2)
NeverPartial == ~(Done /\ consent.mode = "partial" /\ market.bid = 2 /\ B.sol = 1 /\ B.icp = 1)
NeverNetLimit == ~(Done /\ consent.mode = "partial" /\ market.ask = 2 /\ market.high
                    /\ B.icp = 1 /\ B.cash = 124899800)
NeverFloor == ~(Done /\ consent.mode = "cashFallback" /\ consent.minimum = 2
                 /\ market.bid = 2 /\ market.ask = 1 /\ market.live /\ ~market.high /\ B.sol = 2)
NeverStale == ~(phase = "retried" /\ consent.mode = "partial" /\ market.bid = 2
                 /\ market.ask = 2 /\ ~market.live /\ B.sol = 2 /\ B.cash = 25000000)
NeverCashOnly == ~(phase = "retried" /\ consent.mode = "cashFallback"
                   /\ ~market.live /\ B.sol = 0 /\ B.icp = 0 /\ B.cash = 224999800)
NeverEmpty == ~(Done /\ market.bid = 2 /\ market.ask = 0
                 /\ consent.mode = "cashFallback" /\ B.sol = 2 /\ B.cash = 25000000)
NeverRolledBack == ~(phase = "trapped" /\ market = Preview /\ B.heldSol = 2)
=========================================================================
