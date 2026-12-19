---------------------------- MODULE NetMinimum ----------------------------
EXTENDS Naturals, Sequences
IC == INSTANCE ICRules
I == INSTANCE ICIngress
C == INSTANCE ICClock
R == INSTANCE Rechain
CONSTANT Fault
VARIABLE s
vars == <<s>>
Owners == <<"venue","reserve","maker">>

\* T-09 admission after selecting two depth plans. All quantities are
\* integer atoms. Price units are quote atoms per 100 base atoms.
Cases == {"equal","above","absolute","proportion","fraction","slack","soldMore",
          "full","allOnly","over","atPrices","slippage","badBid","badAsk",
          "atBudget","subsidy","noSource","noTarget","down","up","edited",
          "expired","cutoff","zeroAbs","zeroRatio","zeroSize"}
Band == {"atPrices","slippage","badBid","badAsk"}
Terms(k) ==
    [seller |-> "alice", sellKey |-> 45, buyKey |-> 46,
     source |-> "SOL", target |-> "ICP", partial |-> k \notin {"allOnly","full"},
     requested |-> IF k="zeroSize" THEN 0 ELSE 200, floor |-> 9500, cap |-> 1050,
     absolute |-> CASE k="zeroAbs" -> 0 [] k="atPrices" -> 903
                   [] k \in Band \/ k \in {"proportion","fraction","down"} -> 900
                   [] OTHER -> 950,
     fullMin |-> CASE k="zeroRatio" -> 0 [] k="fraction" -> 1901 [] k="slack" -> 1899
                  [] k="atPrices" -> 1806 [] k \in {"absolute","badBid","badAsk","over"} -> 1800
                  [] OTHER -> 1900,
     deadline |-> CASE k="expired" -> 2 [] k="cutoff" -> 3 [] OTHER -> 5]
Slice(q,p) == [q |-> q,p |-> p]
DepthPlan(k) ==
    LET sold == CASE k="full" -> 200 [] k="over" -> 201 [] k="soldMore" -> 101 [] OTHER -> 100
        got == CASE k="full" \/ k="over" -> 1900 [] k="above" -> 951
                [] k \in {"absolute","proportion"} -> 949 [] k \in {"badBid","badAsk"} -> 900
                [] k \in Band -> 903 [] k="atBudget" -> 989 [] k="subsidy" -> 995
                [] OTHER -> 950
        bid1 == IF k \in Band THEN 9500 ELSE 10001
        bid2 == CASE k="badBid" -> 9499 [] k \in Band -> 9500 [] OTHER -> 9974
        ask1 == IF k \in Band THEN 1050 ELSE 1000
        ask2 == CASE k="badAsk" -> 1051 [] k \in Band -> 1050
                 [] k="atBudget" -> 1014 [] k="subsidy" -> 1004 [] OTHER -> 1002
    IN [sale |-> IF k="noSource" THEN <<>> ELSE <<Slice(60,bid1),Slice(sold-60,bid2)>>,
        purchase |-> IF k="noTarget" THEN <<>> ELSE <<Slice(399,ask1),Slice(got-399,ask2)>>]
Preview(k) == CASE k="down" -> "equal" [] k="up" -> "noTarget" [] OTHER -> k
Live(k) == CASE k="down" -> "proportion" [] k="up" -> "equal" [] OTHER -> k
Initial(k) ==
    [venue |-> [book |-> Preview(k), result |-> <<>>, fills |-> <<>>,
                source |-> 300, target |-> 0, cash |-> 4980, hold |-> 20020, lock |-> 7,
                bidCash |-> 30000, bidSource |-> 0, askCash |-> 0, askTarget |-> 3000,
                vault |-> 0, treasury |-> 0],
     reserve |-> [source |-> 300, target |-> 3000, cash |-> 55007, calls |-> 0],
     maker |-> 0]

\* Gross and fees are floored per maker before summing the leg.
RECURSIVE Total(_)
Total(xs) == IF xs = <<>> THEN 0 ELSE Head(xs)+Total(Tail(xs))
Stats(q,g,m,t,v) == [qty |-> q,gross |-> g,maker |-> m,taker |-> t,vault |-> v]
Leg(orders) ==
    LET gs == [i \in DOMAIN orders |-> (orders[i].q*orders[i].p+
                                       (IF Fault = "ceil" THEN 99 ELSE 0)) \div 100]
        mf == [i \in DOMAIN gs |-> gs[i] \div 2000]
        tf == [i \in DOMAIN gs |-> gs[i] \div 1000]
        pool == [i \in DOMAIN gs |-> (mf[i]+tf[i]) \div 2]
    IN Stats(Total([i \in DOMAIN orders |-> orders[i].q]),Total(gs),
             IF Fault = "makerSum" THEN Total(gs) \div 2000 ELSE Total(mf),
             IF Fault = "takerSum" THEN Total(gs) \div 1000 ELSE Total(tf),
             IF Fault = "splitSum" THEN (Total(mf)+Total(tf)) \div 2 ELSE Total(pool))
Eligible(v,t,p,x,y) ==
    LET net == IF Fault = "gross" THEN x.gross ELSE x.gross-x.taker
        cost == IF Fault = "skipFee" THEN y.gross ELSE y.gross+y.taker
        budget == net + (IF Fault = "cash" THEN v.cash ELSE 0)
        absolute == y.qty>=t.absolute \/ Fault = "absolute"
        ratio == CASE Fault = "divide" -> y.qty>=((t.fullMin*x.qty) \div t.requested)
                  [] Fault = "strict" -> y.qty*t.requested>t.fullMin*x.qty
                  [] Fault = "ratio" -> TRUE
                  [] OTHER -> y.qty*t.requested>=t.fullMin*x.qty
    IN /\ x.qty>0 /\ y.qty>0 /\ x.qty<=v.source
       /\ (x.qty<=t.requested \/ Fault = "size")
       /\ (t.partial \/ x.qty=t.requested \/ Fault = "partial")
       /\ (cost<=budget \/ (Fault = "oldHold" /\ cost<=budget+v.hold))
       /\ (IF Fault = "either" THEN absolute \/ ratio ELSE absolute /\ ratio)
       /\ (\A i \in DOMAIN p.sale : p.sale[i].p>=t.floor \/ Fault = "floor")
       /\ (\A i \in DOMAIN p.purchase : p.purchase[i].p<=t.cap \/ Fault = "cap")
Trade(v,x,y) ==
    LET fees == x.taker+x.maker+y.taker+y.maker
        pool == x.vault+y.vault
    IN [v EXCEPT !.source=@-x.qty, !.target=@+y.qty,
           !.cash=@+x.gross-x.taker-y.gross-y.taker,
           !.bidCash=@-x.gross-x.maker, !.bidSource=@+x.qty,
           !.askCash=@+y.gross-y.maker, !.askTarget=@-y.qty,
           !.vault=@+pool, !.treasury=@+fees-pool,
           !.fills= <<x,y>>]
Apply(v,t) ==
    LET p == DepthPlan(v.book)
        x == Leg(p.sale)
        y == Leg(p.purchase)
        pay == Eligible(v,t,p,x,y)
        moved == IF pay THEN Trade(v,x,y)
                 ELSE IF Fault = "sourceOnly" /\ x.qty>0 /\ y.qty=0 THEN Trade(v,x,y)
                 ELSE IF Fault = "payEmpty" /\ x.qty=0 THEN Trade(v,x,y) ELSE v
        settled == IF pay /\ Fault = "release"
                   THEN [moved EXCEPT !.cash=@+v.hold,!.hold=0] ELSE moved
    IN [settled EXCEPT !.result= <<t, IF pay THEN "paid" ELSE "killed">>]
Reduce(owner,d,a) ==
    CASE owner="reserve" -> R!Accept(IF Fault = "call" THEN [d EXCEPT !.calls=@+1] ELSE d)
    [] owner="maker" -> R!Accept(d)
    [] a.op="depth" -> R!Accept([d EXCEPT !.book=a.book])
    [] Fault = "expiryFirst" /\ a.at>=a.t.deadline -> R!Refuse("expired")
    [] d.result # <<>> ->
        IF Fault = "repeat" THEN R!Accept(d)
        ELSE R!Refuse(IF d.result[1]=a.t \/ Fault = "reuse" THEN "ok" ELSE "conflict")
    [] a.at>=a.t.deadline /\ Fault # "deadline" -> R!Refuse("expired")
    [] (a.t.absolute=0 \/ a.t.fullMin=0 \/ a.t.requested=0) /\ Fault # "zero" -> R!Refuse("invalid")
    [] OTHER -> R!Accept(Apply(d,a.t))
Swap(t,at) == [op |-> "swap",t |-> t,at |-> at]
Requote(b) == [op |-> "depth",book |-> b]
Turn(c,a,trap) ==
    LET r == R!Dispatch(c,Owners,a,Reduce,TRUE,FALSE)
        visible == IC!Commit(c,r.state,~trap \/ Fault = "trap",TRUE)
        next == IF trap /\ Fault = "record" THEN [visible EXCEPT !.history=r.state.history] ELSE visible
    IN [chain |-> next, framed |-> R!Frame(c,Owners,a,r),
        status |-> IF trap THEN "trap" ELSE IF r.kind="commit" THEN "ok" ELSE r.reason]

\* Independent table of authorized outcomes with both maker and taker
\* totals. No branch reuses the planner's leg calculation or price gates.
Invalid == {"zeroAbs","zeroRatio","zeroSize"}
Paid == {"equal","above","slack","full","atPrices","atBudget","up","cutoff"}
Audit(v,k) ==
    LET band == k="atPrices"
        all == k="full"
        sold == IF all THEN 200 ELSE 100
        got == CASE all -> 1900 [] band -> 903 [] k="atBudget" -> 989
                [] k="above" -> 951 [] OTHER -> 950
        x == CASE all -> Stats(200,19963,9,19,13) [] band -> Stats(100,9500,3,8,5)
              [] OTHER -> Stats(100,9989,4,9,6)
        y == CASE all -> Stats(1900,19030,8,18,13) [] band -> Stats(903,9481,4,9,6)
              [] k="atBudget" -> Stats(989,9972,3,8,5) [] k="above" -> Stats(951,9521,3,8,5)
              [] OTHER -> Stats(950,9511,3,8,5)
        residual == CASE all -> 896 [] band -> 2 [] k="atBudget" -> 0
                    [] k="above" -> 451 [] OTHER -> 461
    IN [v EXCEPT !.source=300-sold, !.bidSource=sold, !.target=got, !.askTarget=3000-got,
            !.cash=4980+residual,
            !.bidCash=IF all THEN 10028 ELSE IF band THEN 20497 ELSE 20007,
            !.askCash=y.gross-y.maker, !.fills= <<x,y>>,
            !.vault=IF all THEN 26 ELSE 11, !.treasury=IF all THEN 28 ELSE 13]
Expected(k,at,changed,restored) ==
    LET m == Initial(k)
        active == IF changed THEN Live(k) ELSE Preview(k)
        prefix == IF changed /\ Live(k)#Preview(k) THEN <<Requote(Live(k))>> ELSE <<>>
        v == IF k \in Paid THEN Audit(m.venue,k) ELSE m.venue
        ticket == <<Terms(k), IF k \in Paid THEN "paid" ELSE "killed">>
        done == IF at=0 THEN m.venue ELSE [v EXCEPT !.result=ticket]
        events == IF at=0 THEN prefix ELSE Append(prefix,Swap(Terms(k),at))
    IN [memory |-> [m EXCEPT !.venue=[done EXCEPT !.book=IF restored THEN "equal" ELSE active]],
        history |-> IF restored THEN Append(events,Requote("equal")) ELSE events]
Init ==
    \E k \in Cases : s=[k |-> k, c |-> R!Start(Initial(k)), phase |-> "review",
       mode |-> "", stamp |-> 0, restored |-> FALSE, ok |-> TRUE, clock |-> C!Start({"venue"},1),
       ingress |-> I!Entry(10)]
Review ==
    /\ s.phase="review"
    /\ LET changed == Live(s.k)#Preview(s.k)
           r == Turn(s.c,Requote(Live(s.k)),FALSE)
           t == Terms(s.k)
           form == IF s.k="edited" THEN [t EXCEPT !.absolute=@+1] ELSE t
           send == form=t \/ Fault = "edit"
       IN s'=[s EXCEPT !.phase=IF send THEN "ready" ELSE "newReview",
               !.ok=(send=(s.k#"edited")) /\ (~changed \/ r.framed),
               !.ingress=IF send THEN I!Receive(@,1) ELSE @,
               !.c=IF changed THEN r.chain ELSE @]
Submit ==
    /\ s.phase="ready" /\ I!CanStart(s.ingress,2)
    /\ \E mode \in {"ok","lost","trap"} :
       /\ mode="ok" \/ s.k \in {"equal","cutoff","noTarget"}
       /\ LET trap == mode="trap"
              clock == C!Advance(s.clock,"venue",2)
              t == Terms(s.k)
              c == IF Fault = "stale" THEN R!Start(Initial(s.k)) ELSE s.c
              r == Turn(c,Swap(t,C!Now(clock,"venue")),trap)
              result == IF trap THEN "rejected" ELSE "replied"
              reply == I!Respond(I!Start(s.ingress,2),2,result,r.status)
              expected == CASE trap -> "trap" [] s.k \in Invalid -> "invalid"
                          [] ~C!Live(clock,"venue",t.deadline) -> "expired" [] OTHER -> "ok"
          IN s'=[s EXCEPT !.phase="sent", !.clock=clock, !.c=r.chain, !.mode=mode,
                  !.stamp=IF expected="ok" THEN 2 ELSE 0, !.ok=@ /\ r.framed /\ reply.payload=expected,
                  !.ingress=IF mode="lost" THEN I!Forget(reply) ELSE reply]
RestoreDepth ==
    /\ s.phase="sent" /\ s.k="noTarget" /\ s.mode="lost"
    /\ LET r == Turn(s.c,Requote("equal"),FALSE)
       IN s'=[s EXCEPT !.phase="restored",!.restored=TRUE,!.c=r.chain,!.ok=@ /\ r.framed]
Retry ==
    /\ s.phase \in {"sent","restored"} /\ s.k \notin Invalid \cup {"expired"}
    /\ \E change \in {"none","absolute","ratio","policy"} :
       /\ change="none" \/ (s.stamp>0 /\ s.k="equal")
       /\ LET t == Terms(s.k)
              clock == C!Advance(s.clock,"venue",3)
              fresh == CASE change="absolute" -> [t EXCEPT !.absolute=@-1]
                       [] change="ratio" -> [t EXCEPT !.fullMin=@-1]
                       [] change="policy" -> [t EXCEPT !.partial=FALSE] [] OTHER -> t
              expired == s.stamp=0 /\ ~C!Live(clock,"venue",t.deadline)
              r == Turn(s.c,Swap(fresh,C!Now(clock,"venue")),FALSE)
              req == I!Start(I!Receive(I!Entry(10),3),3)
              rep == I!Respond(req,3,"replied",r.status)
              expected == IF change#"none" THEN "conflict" ELSE IF expired THEN "expired" ELSE "ok"
          IN s'=[s EXCEPT !.phase=IF change#"none" THEN change ELSE "retry",
                          !.clock=clock, !.stamp=IF s.stamp=0 /\ ~expired THEN 3 ELSE @,
                          !.c=r.chain, !.ingress=rep, !.ok=@ /\ r.framed /\ rep.payload=expected]
Next == Review \/ Submit \/ RestoreDepth \/ Retry \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
NetMinimumSafety ==
    LET v == s.c.memory.venue
        r == s.c.memory.reserve
        t == Terms(s.k)
    IN /\ s.ok
       /\ s.c=Expected(s.k,s.stamp,s.phase#"review",s.restored)
       /\ R!Replays(Initial(s.k),Owners,Reduce,s.c)
       /\ v.source+v.bidSource=r.source /\ v.target+v.askTarget=r.target
       /\ v.cash+v.hold+v.lock+v.bidCash+v.askCash+v.vault+v.treasury=r.cash
       /\ r.calls=0 /\ v.hold=20020 /\ v.lock=7 /\ v.cash>=4980
       /\ (v.fills # <<>> =>
            LET x == v.fills[1]
                y == v.fills[2]
            IN /\ x.qty>0 /\ x.qty<=t.requested /\ y.qty>0
               /\ t.partial \/ x.qty=t.requested
               /\ y.qty>=t.absolute /\ y.qty*t.requested>=t.fullMin*x.qty
               /\ x.gross-x.taker>=y.gross+y.taker)

NeverEqual == ~(s.k="equal" /\ s.stamp=2)
NeverAbove == ~(s.k="above" /\ s.stamp=2)
NeverAbsMiss == ~(s.k="absolute" /\ s.stamp=2)
NeverRatioMiss == ~(s.k="proportion" /\ s.stamp=2)
NeverFraction == ~(s.k="fraction" /\ s.stamp=2)
NeverSlack == ~(s.k="slack" /\ s.stamp=2)
NeverLargerSale == ~(s.k="soldMore" /\ s.stamp=2)
NeverFull == ~(s.k="full" /\ s.stamp=2)
NeverPartial == ~(s.k="allOnly" /\ s.stamp=2)
NeverOver == ~(s.k="over" /\ s.stamp=2)
NeverBand == ~(s.k="atPrices" /\ s.stamp=2)
NeverSlippage == ~(s.k="slippage" /\ s.stamp=2)
NeverBid == ~(s.k="badBid" /\ s.stamp=2)
NeverAsk == ~(s.k="badAsk" /\ s.stamp=2)
NeverSpent == ~(s.k="atBudget" /\ s.stamp=2)
NeverSubsidy == ~(s.k="subsidy" /\ s.stamp=2)
NeverEmptySource == ~(s.k="noSource" /\ s.stamp=2)
NeverEmptyTarget == ~(s.k="noTarget" /\ s.stamp=2)
NeverDown == ~(s.k="down" /\ s.stamp=2)
NeverUp == ~(s.k="up" /\ s.stamp=2)
NeverEdit == ~(s.phase="newReview" /\ s.ingress.status="absent")
NeverExpired == ~(s.k="expired" /\ s.phase="sent" /\ s.stamp=0)
NeverZeroAbs == ~(s.k="zeroAbs" /\ s.phase="sent" /\ s.stamp=0)
NeverZeroRatio == ~(s.k="zeroRatio" /\ s.phase="sent" /\ s.stamp=0)
NeverZeroSize == ~(s.k="zeroSize" /\ s.phase="sent" /\ s.stamp=0)
NeverLost == ~(s.k="equal" /\ s.mode="lost" /\ s.ingress.status="done")
NeverTrap == ~(s.k="equal" /\ s.mode="trap" /\ s.stamp=0)
NeverRecovery == ~(s.k="equal" /\ s.mode="trap" /\ s.phase="retry" /\ s.stamp=3)
NeverReplay == ~(s.k="equal" /\ s.mode="lost" /\ s.phase="retry" /\ s.stamp=2)
NeverRestored == ~(s.restored /\ s.phase="retry")
NeverLateReplay == ~(s.k="cutoff" /\ s.mode="lost" /\ s.phase="retry" /\ s.stamp=2)
NeverLateRetry == ~(s.k="cutoff" /\ s.mode="trap" /\ s.phase="retry" /\ s.stamp=0)
NeverConflictAbs == ~(s.phase="absolute")
NeverConflictRatio == ~(s.phase="ratio")
NeverConflictMode == ~(s.phase="policy")
=============================================================================
