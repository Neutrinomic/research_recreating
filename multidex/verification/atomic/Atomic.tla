------------------------------ MODULE Atomic ------------------------------
EXTENDS Naturals, Sequences
IC == INSTANCE ICRules
I == INSTANCE ICIngress
R == INSTANCE Rechain

CONSTANT Fault
VARIABLE s
vars == <<s>>
Owners == <<"venue","reserve","maker">>

\* T-08. One funded buyer of SOL and seller of ICP (Bo), one taker
\* (Alice), and a separate resting bid of Alice that must remain funded.
\* All dollar entries are ckUSDC atoms. Native sizes are exact, and
\* prices in this finite fixture are integral quote atoms per whole base.
SOL == 2000000000
ICP == 200000000
Depth(book) == CASE book="none" -> 0 [] book="thin" -> ICP \div 2 [] OTHER -> ICP
Initial(book) ==
    [venue |-> [ask |-> IF book="high" THEN 100000000 ELSE 99900000,
                bid |-> 100100000, rev |-> 0, ticket |-> <<>>, fills |-> <<>>,
                cash |-> 4980000, held |-> 20020000, sol |-> SOL, icp |-> 0,
                boCash |-> 49599800, bidHold |-> 200400200, boSol |-> 0,
                askHold |-> Depth(book), boIcp |-> ICP-Depth(book),
                vault |-> 0, treasury |-> 0],
     reserve |-> [calls |-> 0, usd |-> 275000000, sol |-> SOL, icp |-> ICP],
     maker |-> IF book="probe" THEN [seconds |-> 0, cutoff |-> 0]
               ELSE [seconds |-> 10, cutoff |-> 10]]
Request == [who |-> "Alice", sell |-> 45, buy |-> 46,
            sold |-> SOL, bought |-> ICP, floor |-> 100000000, cap |-> 105000000, until |-> 5]
MakerFee(g) == g \div 2000
TakerFee(g) == g \div 1000
Pool(g) == (MakerFee(g)+TakerFee(g)) \div 2

\* A sale-only intermediate exists inside the projected state. It is
\* neither a valid public receipt nor a separately committable message.
Sale(v,g) ==
    [v EXCEPT !.sol = @-SOL, !.boSol = @+SOL,
         !.boCash = @+v.bidHold-g-MakerFee(g), !.bidHold = 0,
         !.vault = @+Pool(g), !.treasury = @+TakerFee(g)+MakerFee(g)-Pool(g),
         !.fills = <<[side |-> "sell", gross |-> g]>>]
Pair(v,g,h) ==
    LET q == Sale(v,g)
        pay == h+TakerFee(h)
        net == g-TakerFee(g)
    IN [q EXCEPT !.cash = @+net-pay,
            !.icp = @+ICP, !.askHold = @-ICP,
            !.boCash = @+h-MakerFee(h),
            !.vault = @+Pool(h),
            !.treasury = @+TakerFee(h)+MakerFee(h)-Pool(h),
            !.fills = Append(@,[side |-> "buy",gross |-> h])]
Plan(v,a) ==
    LET t == a.terms
        g == 2*v.bid
        h == 2*v.ask
        funded == h+TakerFee(h) <= g - TakerFee(g) +
                  (IF Fault = "cash" THEN v.cash ELSE 0)
        enough == v.askHold >= t.bought /\ v.sol >= t.sold
        fill == enough /\ funded /\ v.bid >= t.floor /\ v.ask <= t.cap
        q == IF fill THEN Pair(v,g,h)
             ELSE IF ~enough /\ Fault = "saleOnly" THEN Sale(v,g) ELSE v
        paid == IF Fault = "fee" /\ fill THEN
                    [q EXCEPT !.vault = @+1, !.treasury = @-1]
                ELSE IF Fault = "unhold" /\ fill THEN
                    [q EXCEPT !.cash = @+q.held, !.held = 0]
                ELSE q
    IN [paid EXCEPT !.rev = @+1, !.ticket = <<t, IF fill THEN "paid" ELSE "killed">>]

\* Each dispatch visits the three actual owners. The reserve owner is
\* unchanged for op 18. An armed control refreshes only on a new record.
Reduce(owner,d,a) ==
    CASE owner="reserve" -> R!Accept(IF Fault = "call" THEN [d EXCEPT !.calls = @+1] ELSE d)
    [] owner="maker" -> R!Accept(IF d.seconds=0 THEN d ELSE [d EXCEPT !.cutoff = a.at+d.seconds])
    [] d.ticket # <<>> ->
          IF Fault = "repeat" THEN R!Accept([d EXCEPT !.rev = @+1])
          ELSE IF (a.terms=d.ticket[1] \/ Fault = "ignoreTerms")
                   /\ ~(Fault = "expiryFirst" /\ a.at>=a.terms.until)
               THEN R!Refuse("replay") ELSE R!Refuse("conflict")
    [] a.at>=a.terms.until -> R!Refuse("expired")
    [] OTHER -> R!Accept(Plan(d,a))

\* Projection and late traps share the host commit boundary. A fault at
\* the first cut exposes the private one-leg proposal to the check.
Turn(c,a,mode) ==
    LET r == IF mode="sale"
             THEN [kind |-> "trap", state |-> c]
             ELSE R!Dispatch(c,Owners,a,Reduce,mode#"busy" \/ Fault = "admit",FALSE)
        \* The route credits the taker before settling the two makers.
        projected == [c EXCEPT !.memory.venue =
            [Sale(@,200200000) EXCEPT !.icp = ICP, !.ticket = <<a.terms,"half">>]]
        candidate == IF mode="sale" THEN projected ELSE r.state
        returns == CASE mode="sale" -> Fault = "leakSale"
                     [] mode="late" -> Fault = "leakLate"
                     [] OTHER -> TRUE
        next == IC!Commit(c,candidate,returns,mode#"budget" \/ Fault = "overrun")
        visible == IF mode="late" /\ Fault = "journal" THEN [next EXCEPT !.history = r.state.history]
                   ELSE next
        code == CASE mode \in {"sale","late","budget"} -> "trap"
                  [] r.kind="busy" -> "busy"
                  [] r.kind="commit" -> "ok"
                  [] r.reason="replay" -> "ok"
                  [] OTHER -> r.reason
    IN [chain |-> visible, code |-> code, framed |-> R!Frame(c,Owners,a,r)]

\* Independent expected owner images use explicit audited balances.
Expected(book,at) ==
    LET base == Initial(book)
        done == book \in {"exact","probe"}
        result == IF ~done THEN base.venue ELSE
            [base.venue EXCEPT !.sol = 0, !.icp = ICP, !.boCash = 249400000,
                   !.boSol = SOL, !.bidHold = 0, !.askHold = 0,
                   !.vault = 300000, !.treasury = 300000,
                   !.fills = <<[side |-> "sell", gross |-> 200200000],
                               [side |-> "buy", gross |-> 199800000]>>]
    IN IF at=0 THEN R!Start(base) ELSE
       [memory |-> [base EXCEPT !.maker.cutoff = IF book="probe" THEN 0 ELSE 10+at,
                           !.venue = [result EXCEPT !.rev = 1,
                                 !.ticket = <<Request, IF done THEN "paid" ELSE "killed">>]],
        history |-> <<[terms |-> Request, at |-> at]>>]

Init ==
    \E b \in {"exact","high","thin","none","probe"} :
        s = [book |-> b, stage |-> "start", chain |-> R!Start(Initial(b)), at |-> 0,
             ingress |-> I!Receive(I!Entry(6),1), mode |-> "", retry |-> "", ok |-> TRUE]
Submit ==
    /\ s.stage="start" /\ I!CanStart(s.ingress,1)
    /\ \E mode \in {"normal","lost","sale","late","budget","busy"} :
       /\ IF s.book="probe" THEN mode="sale"
          ELSE mode \in {"normal","lost","busy"} \/ s.book="exact"
       /\ LET t == IF s.book="probe" THEN [Request EXCEPT !.sell=43, !.buy=44] ELSE Request
              a == [at |-> 1, terms |-> t]
              r == Turn(s.chain,a,mode)
              trap == mode \in {"sale","late","budget"}
              result == IF trap THEN "rejected" ELSE "replied"
              expected == IF trap THEN "trap" ELSE IF mode="busy" THEN "busy" ELSE "ok"
              rep == I!Respond(I!Start(s.ingress,1),1,result,r.code)
          IN s' = [s EXCEPT !.stage = "after", !.mode = mode, !.chain = r.chain,
                      !.at = IF expected="ok" THEN 1 ELSE 0,
                      !.ingress = IF mode="lost" THEN I!Forget(rep) ELSE rep,
                      !.ok = r.framed /\ r.code=expected]
\* The installed probe sends both faulting inputs in order. The second
\* has fresh keys. The candidate then receives 45/46, 45/46 and a change.
SecondTrap ==
    /\ s.stage="after" /\ s.book="probe"
    /\ LET msg == I!Receive(I!Entry(6),2)
           r == Turn(s.chain,[at |-> 2,terms |-> Request],"late")
           rep == I!Respond(I!Start(msg,2),2,"rejected",r.code)
       IN s' = [s EXCEPT !.stage = "both", !.ingress = rep, !.chain = r.chain,
                          !.ok = @ /\ r.framed /\ rep.payload="trap"]
Restart ==
    /\ s.stage=(IF s.book="probe" THEN "both" ELSE "after")
    /\ s' = [s EXCEPT !.stage = "restored",
             !.chain = IF Fault = "wipe" THEN R!Start(Initial(s.book)) ELSE @]
Retry ==
    /\ s.stage="restored" /\ s.book#"probe"
    /\ \E kind \in {"again","deadline","changed","peer"} :
       /\ kind \in {"again","deadline"} \/ s.at=1
       /\ LET now == IF kind="deadline" THEN 5 ELSE 2
              msg == I!Receive(I!Entry(6),now)
              t == CASE kind="changed" -> [Request EXCEPT !.bought = @-1]
                     [] kind="peer" -> [Request EXCEPT !.buy = 47]
                     [] OTHER -> Request
              r == Turn(s.chain,[at |-> now, terms |-> t],"normal")
              rep == I!Respond(I!Start(msg,now),now,"replied",r.code)
              expected == CASE kind \in {"changed","peer"} -> "conflict"
                           [] s.at=0 /\ now=5 -> "expired"
                           [] OTHER -> "ok"
          IN s' = [s EXCEPT !.stage = "done", !.retry = kind, !.chain = r.chain,
                      !.at = IF s.at=0 /\ expected="ok" THEN now ELSE s.at,
                      !.ingress = rep, !.ok = @ /\ r.framed /\ rep.payload=expected]
ProbeRetry ==
    /\ s.book="probe" /\ s.stage \in {"restored","once","twice"}
    /\ LET changed == s.stage="twice"
           t == IF changed THEN [Request EXCEPT !.bought = @-1] ELSE Request
           now == IF s.stage="restored" THEN 3 ELSE 4
           msg == I!Receive(I!Entry(6),now)
           r == Turn(s.chain,[at |-> now,terms |-> t],"normal")
           rep == I!Respond(I!Start(msg,now),now,"replied",r.code)
           expected == IF changed THEN "conflict" ELSE "ok"
           phase == CASE s.stage="restored" -> "once" [] changed -> "checked" [] OTHER -> "twice"
       IN s' = [s EXCEPT !.stage = phase, !.at = 3, !.chain = r.chain, !.ingress = rep,
                         !.ok = @ /\ r.framed /\ rep.payload=expected]
Next == Submit \/ SecondTrap \/ Restart \/ Retry \/ ProbeRetry \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
AtomicSafety ==
    LET v == s.chain.memory.venue
        reserve == s.chain.memory.reserve
    IN /\ s.ok
       /\ s.chain = Expected(s.book,s.at)
       /\ R!Replays(Initial(s.book),Owners,Reduce,s.chain)
       /\ v.cash + v.held + v.boCash + v.bidHold + v.vault + v.treasury = reserve.usd
       /\ v.sol+v.boSol = reserve.sol /\ v.icp+v.askHold+v.boIcp = reserve.icp
       /\ reserve.calls=0 /\ v.cash=4980000 /\ v.held=20020000
       /\ s.stage="after" /\ s.mode="lost" => s.ingress.status="done"
NeverSaleTrap == ~(s.stage="after" /\ s.mode="sale" /\ s.at=0)
NeverLateTrap == ~(s.stage="after" /\ s.mode="late" /\ s.at=0)
NeverBudget == ~(s.stage="after" /\ s.mode="budget" /\ s.at=0)
NeverBusy == ~(s.stage="after" /\ s.mode="busy" /\ s.at=0)
NeverExact == ~(s.stage="after" /\ s.mode="normal" /\ s.book="exact" /\ s.at=1)
NeverHigh == ~(s.book="high" /\ s.at=1)
NeverThin == ~(s.book="thin" /\ s.at=1)
NeverAbsent == ~(s.book="none" /\ s.at=1)
NeverLost == ~(s.mode="lost" /\ s.ingress.status="done" /\ s.at=1)
NeverSaleRetry == ~(s.mode="sale" /\ s.retry="again" /\ s.at=2)
NeverLateRetry == ~(s.mode="late" /\ s.retry="again" /\ s.at=2)
NeverExpired == ~(s.mode="late" /\ s.retry="deadline" /\ s.at=0)
NeverLateReplay == ~(s.mode="lost" /\ s.retry="deadline" /\ s.at=1 /\ s.book="exact")
NeverKilledReplay == ~(s.mode="lost" /\ s.retry="again" /\ s.at=1 /\ s.book="thin")
NeverMismatch == ~(s.mode="lost" /\ s.retry="changed" /\ s.at=1)
NeverPeer == ~(s.mode="lost" /\ s.retry="peer" /\ s.at=1)
NeverProbe == ~(s.book="probe" /\ s.stage="checked" /\ s.at=3)
=============================================================================
