------------------------------ MODULE Direct ------------------------------
EXTENDS Naturals, Sequences
IC == INSTANCE ICRules
I == INSTANCE ICIngress
C == INSTANCE ICClock
R == INSTANCE Rechain
CONSTANT Fault
VARIABLE s
vars == <<s>>
Owners == <<"venue","reserve","maker">>
\* k names a finite fixture, not a user-controlled request flag.
\* Three eligible funded makers are held in a permutation of arrival order.
Partials == {"part","partMin","partFloor","partSelf","partFunds","partExpiry"}
BudgetEdge == {"spent","oneLeft"}
Cases == {"walk","full","thin","short","sell","sellThin","floor","cap","dust",
          "aboveMin","belowNet","reserved","zero","empty","floorAt","capAt","buySelf"} \cup Partials \cup BudgetEdge
Terms(k) ==
    LET buy == k \notin ({"sell","sellThin","floor","belowNet","floorAt"} \cup Partials)
    IN [key |-> 7, buy |-> buy, limit |-> IF k \in BudgetEdge THEN 50 ELSE IF buy THEN 62 ELSE 48,
        amount |-> CASE ~buy -> 12003 [] k="dust" -> 6208 [] k="spent" -> 1251
                   [] k="oneLeft" -> 1252 [] OTHER -> 6903,
        exact |-> (~buy /\ k \notin Partials) \/ k \in {"full","short","dust"},
        until |-> CASE k="partExpiry" -> 2 [] k="part" -> 3 [] OTHER -> 5,
        minimum |-> CASE k \in BudgetEdge -> 2501 [] k="zero" -> 0 [] k="aboveMin" -> 13720
                     [] k="partMin" -> 4997 [] k="floorAt" -> 5957
                     [] k \in Partials \/ k \in {"sellThin","floor"} -> 4996
                     [] k="belowNet" -> 5978 [] ~buy -> 5977
                     [] k="walk" -> 13719 [] k="capAt" -> 13059 [] OTHER -> 9500]
Maker(id,p,q) == [id |-> id,p |-> p,q |-> q,mine |-> FALSE]
Initial(k) ==
    LET price == CASE k="cap" -> 63 [] k="floor" \/ k="partFloor" -> 47
                  [] k="capAt" -> 62 [] k="floorAt" -> 48
                  [] Terms(k).buy -> 51 [] OTHER -> 49
        free == IF k="reserved" THEN 6902 ELSE 8000
        base == IF k="partFunds" THEN 12002 ELSE 15000
        heldBase == IF k \in ({"buySelf","partFunds"} \cup BudgetEdge) THEN 2000 ELSE 0
        external == IF k="buySelf" \/ k \in BudgetEdge THEN 38000 ELSE 40000
        far == IF k \in {"buySelf","partSelf"} THEN [Maker(1,price,2000) EXCEPT !.mine = TRUE]
               ELSE Maker(1,price,30000)
        \* The second order at the same price is the caller's own ask.
        asks == IF k \in BudgetEdge THEN
                  <<[Maker(3,50,2000) EXCEPT !.mine = TRUE], far, Maker(2,50,2501)>>
                ELSE <<Maker(3,50,7500), far, Maker(2,50,2500)>>
    IN [venue |-> [orders |-> asks,
                   cash |-> free, base |-> base, heldBase |-> heldBase, held |-> 2000, locked |-> 500,
                   otherCash |-> 30000, otherBase |-> external,
                   fills |-> <<>>, ticket |-> <<>>, vault |-> 0, treasury |-> 0],
        reserve |-> [cash |-> free+32500, base |-> base+heldBase+external, calls |-> 0], maker |-> 0]
Smaller(a,b) == IF a<b THEN a ELSE b
\* Prices are ckUSDC atoms per 100 base atoms in this scaled fixture.
Cost(q,p) == IF Fault = "ceil" THEN (q*p+99) \div 100 ELSE (q*p) \div 100
\* Shrink only an unaffordable slice. Apply the two floors separately
\* to reserve the worst taker fee without rounding up the quantity.
Affordable(c,p) ==
    LET gross == IF Fault = "gross" THEN c ELSE (c*1000) \div 1001
    IN (gross*100) \div p
Before(a,b,buy) ==
    IF a.p=b.p THEN IF Fault = "fifo" THEN a.id>b.id ELSE a.id<b.id
    ELSE IF buy # (Fault = "priority") THEN a.p<b.p ELSE a.p>b.p
Slice(i,q,p,g) == [id |-> i,qty |-> q,price |-> p,gross |-> g]
Empty == [selfCross |-> FALSE,qty |-> 0,gross |-> 0,taker |-> 0,maker |-> 0,vault |-> 0,fills |-> <<>>]
RECURSIVE Walk(_,_,_,_)
Walk(rows,t,target,w) ==
    \* Check the actual debit before inspecting the next maker. A positive
    \* remainder still encounters a self order before any sizing attempt.
    IF rows = <<>> \/ w.qty>=target
       \/ (t.buy /\ t.amount=w.gross+w.taker /\ Fault # "pastBudget")
       \/ (Fault = "earlyDust" /\ t.buy /\ t.amount=w.gross+w.taker+1)
    THEN w ELSE
    LET index == CHOOSE i \in DOMAIN rows : \A j \in DOMAIN rows :
                    i=j \/ Before(rows[i],rows[j],t.buy)
        m == rows[index]
        p == IF Fault = "atLimit" THEN t.limit ELSE m.p
        priceOK == IF p=t.limit THEN Fault # "strict" ELSE IF t.buy THEN p<t.limit ELSE p>t.limit
        budget == IF Fault = "reset" THEN t.amount ELSE t.amount-w.gross-w.taker
        left == Smaller(target-w.qty,m.q)
        full == Cost(left,p)
        q == IF t.buy /\ full+(full \div 1000)>budget
             THEN Smaller(left,Affordable(budget,p)) ELSE left
        g == Cost(q,p)
        taker == g \div 1000
        maker == g \div 2000
        next == [w EXCEPT !.qty = @+q, !.gross = @+g, !.maker = @+maker,
                      !.taker = IF Fault = "aggregate" THEN (w.gross+g) \div 1000 ELSE @+taker,
                      !.vault = @+(taker+maker) \div 2,
                      !.fills = Append(@,Slice(m.id,q,p,g))]
    IN IF ~priceOK /\ Fault # "limit" THEN w
       ELSE IF m.mine /\ Fault # "self" THEN [w EXCEPT !.selfCross=TRUE]
       ELSE IF q=0 \/ (g=0 /\ Fault # "dust") THEN w
       ELSE IF q<left THEN next
       ELSE Walk(SelectSeq(rows,LAMBDA x: x.id # m.id),t,target,next)

\* Preserve unfilled quantities in the original slot order. OtherCash
\* and OtherBase combine available and held maker balances.
Remaining(m,fills) ==
    LET matches == SelectSeq(fills,LAMBDA f: f.id=m.id)
    IN IF matches = <<>> THEN m ELSE [m EXCEPT !.q=@-Head(matches).qty]
Book(rows,fills) ==
    LET adjusted == [i \in DOMAIN rows |-> Remaining(rows[i],fills)]
    IN IF Fault = "reuse" THEN rows ELSE SelectSeq(adjusted,LAMBDA m: m.q>0)
Apply(v,t) ==
    LET target == IF ~t.buy THEN t.amount ELSE IF t.exact \/ Fault = "capSize"
                  THEN (((t.amount*1000) \div 1001)*100) \div t.limit ELSE 40000
        w == Walk(v.orders,t,target,Empty)
        out == IF t.buy THEN w.qty ELSE IF Fault = "grossMin" THEN w.gross ELSE w.gross-w.taker
        ok == ~w.selfCross /\ w.qty>0 /\ (out>=t.minimum \/ Fault = "minimum")
              /\ ((~t.exact /\ (t.buy \/ Fault # "forceFull")) \/ w.qty=target \/ Fault = "partial")
        debit == w.gross+w.taker
        net == w.gross-w.taker
        moved == [v EXCEPT !.cash = IF t.buy THEN @-debit ELSE @+net,
                   !.base = IF t.buy THEN @+w.qty ELSE IF Fault = "debitAll" THEN @-t.amount ELSE @-w.qty,
                   !.otherCash = IF t.buy THEN @+w.gross-w.maker ELSE @-w.gross-w.maker,
                   !.otherBase = IF t.buy THEN @-w.qty ELSE @+w.qty,
                   !.vault = @+w.vault, !.treasury = @+w.taker+w.maker-w.vault,
                   !.fills = w.fills, !.orders = Book(v.orders,w.fills)]
        image == IF ok THEN moved ELSE IF Fault = "leak" THEN [v EXCEPT !.orders=moved.orders] ELSE v
    IN [image EXCEPT !.ticket = <<t,IF ok THEN "paid" ELSE "killed">>]
Reduce(owner,v,a) ==
    CASE owner="reserve" -> R!Accept(IF Fault = "call" THEN [v EXCEPT !.calls=@+1] ELSE v)
    [] owner="maker" -> R!Accept(v)
    [] a.op="cancel" -> R!Accept([v EXCEPT !.orders = IF a.all THEN <<>> ELSE
                                           SelectSeq(@,LAMBDA x: x.id#1)])
    [] Fault = "expiryFirst" /\ a.at>=a.terms.until -> R!Refuse("expired")
    [] v.ticket # <<>> -> IF Fault = "repeat" THEN R!Accept(v)
                        ELSE R!Refuse(IF v.ticket[1]=a.terms \/ Fault = "terms"
                                      THEN "ok" ELSE "conflict")
    [] a.at>=a.terms.until /\ Fault # "deadline" -> R!Refuse("expired")
    [] a.terms.minimum=0 /\ Fault # "zero" -> R!Refuse("invalid")
    [] a.terms.buy /\ a.terms.amount>v.cash /\ Fault # "reserve" -> R!Refuse("funds")
    [] ~a.terms.buy /\ a.terms.amount>v.base /\ Fault # "useHold" -> R!Refuse("funds")
    [] OTHER -> R!Accept(Apply(v,a.terms))
SubmitAction(t,at) == [op |-> "swap", terms |-> t, at |-> at]
Cancel(all) == [op |-> "cancel",all |-> all]
Turn(c,a,trap) ==
    LET r == R!Dispatch(c,Owners,a,Reduce,TRUE,FALSE)
        written == IC!Commit(c,r.state,~trap \/ Fault = "trap",TRUE)
    IN [chain |-> written, framed |-> R!Frame(c,Owners,a,r),
        status |-> IF trap THEN "trap" ELSE IF r.kind="commit" THEN "ok" ELSE r.reason]

\* An independent oracle for this bounded book, including maker IDs,
\* credited quantities and both fee accounts. It uses no walk functions.
Removed(k) == k \in {"thin","short","sellThin","empty","part","partMin","partFunds","partExpiry"}
Rejected(k) == k \in {"reserved","zero","partFunds","partExpiry"}
Paid(k) == k \in {"walk","full","thin","cap","sell","part","partFloor","floorAt","capAt","spent"}
Expected(k,success,at) ==
    LET b == Initial(k)
        active == IF Removed(k) THEN [b.venue EXCEPT !.orders =
                     IF k="empty" THEN <<>> ELSE <<b.venue.orders[1],b.venue.orders[3]>>]
                  ELSE b.venue
        prefix == IF Removed(k) THEN <<Cancel(k="empty")>> ELSE <<>>
        head == <<Slice(2,2500,50,1250), Slice(3,7500,50,3750)>>
        prints == CASE k="walk" -> Append(head,Slice(1,3719,51,1896))
                   [] k="full" -> Append(head,Slice(1,1122,51,572))
                   [] k="sell" -> Append(head,Slice(1,2003,49,981))
                   [] k="capAt" -> Append(head,Slice(1,3059,62,1896))
                   [] k="floorAt" -> Append(head,Slice(1,2003,48,961))
                   [] k="spent" -> <<Slice(2,2501,50,1250)>>
                   [] OTHER -> head
        qty == CASE k="walk" -> 13719 [] k="full" -> 11122 [] k \in {"sell","floorAt"} -> 12003
                    [] k="capAt" -> 13059 [] k="spent" -> 2501 [] OTHER -> 10000
        cash == CASE k \in {"walk","capAt"} -> 1099 [] k="full" -> 2424 [] k="sell" -> 13977
                    [] k="spent" -> 6749 [] k="floorAt" -> 13957 [] k \in {"part","partFloor"} -> 12996 [] OTHER -> 2996
        fees == IF k="spent" THEN 1 ELSE IF k \in {"walk","capAt"} THEN 6 ELSE 5
        vault == IF k="spent" THEN 0 ELSE 2
        remaining == CASE k="walk" -> <<Maker(1,51,26281)>>
                        [] k="full" -> <<Maker(1,51,28878)>>
                        [] k="sell" -> <<Maker(1,49,27997)>>
                        [] k="cap" -> <<Maker(1,63,30000)>>
                        [] k="capAt" -> <<Maker(1,62,26941)>>
                        [] k="floorAt" -> <<Maker(1,48,27997)>>
                        [] k="partFloor" -> <<Maker(1,47,30000)>>
                        [] k="spent" -> <<[Maker(3,50,2000) EXCEPT !.mine=TRUE], Maker(1,51,30000)>>
                        [] OTHER -> <<>>
        end == [active EXCEPT !.orders = remaining, !.cash = cash, !.base = IF Terms(k).buy THEN @+qty ELSE @-qty,
            !.otherBase = IF Terms(k).buy THEN @-qty ELSE @+qty,
            !.otherCash = 38000-cash-fees, !.vault = vault, !.treasury = fees-vault, !.fills = prints]
        v == IF Paid(k) THEN end ELSE active
        post == [v EXCEPT !.ticket = <<Terms(k),IF Paid(k) THEN "paid" ELSE "killed">>]
    IN [memory |-> [b EXCEPT !.venue = IF success THEN post ELSE active],
        history |-> IF success THEN Append(prefix,SubmitAction(Terms(k),at)) ELSE prefix]
Init ==
    \E k \in Cases : s=[k |-> k,c |-> R!Start(Initial(k)), stage |-> "view",
        clock |-> C!Start({"venue"},1), ingress |-> I!Receive(I!Entry(10),1), ok |-> TRUE, saved |-> FALSE, modeChanged |-> FALSE, mode |-> ""]
Depth ==
    /\ s.stage="view"
    /\ LET moved == Turn(s.c,Cancel(s.k="empty"),FALSE)
       IN s'=[s EXCEPT !.stage="ready", !.c=IF Removed(s.k) THEN moved.chain ELSE @]
Submit ==
    /\ s.stage="ready" /\ I!CanStart(s.ingress,2)
    /\ \E mode \in {"ok","lost","trap"} :
       /\ mode="ok" \/ s.k \in {"walk","sell","short","part"}
       /\ LET trap == mode="trap"
              clock == C!Advance(s.clock,"venue",2)
              a == SubmitAction(Terms(s.k),C!Now(clock,"venue"))
              before == IF Fault = "stale" THEN R!Start(Initial(s.k)) ELSE s.c
              r == Turn(before,a,trap)
              result == IF trap THEN "rejected" ELSE "replied"
              reply == I!Respond(I!Start(s.ingress,2),2,result,r.status)
              expected == CASE trap -> "trap" [] s.k="zero" -> "invalid"
                          [] ~C!Live(clock,"venue",a.terms.until) -> "expired"
                          [] s.k \in {"reserved","partFunds"} -> "funds" [] OTHER -> "ok"
          IN s'=[s EXCEPT !.stage="sent", !.clock=clock, !.c=r.chain, !.mode=mode,
                  !.saved=~trap /\ ~Rejected(s.k), !.ok=r.framed /\ reply.payload=expected,
                  !.ingress=IF mode="lost" THEN I!Forget(reply) ELSE reply]
Retry ==
    /\ s.stage="sent" /\ ~Rejected(s.k)
    /\ \E change \in {"mode","min","none"} :
       /\ change="none" \/ (s.saved /\ (change="min" \/ s.k="part"))
       /\ LET t == Terms(s.k)
              clock == C!Advance(s.clock,"venue",3)
              fresh == CASE change="min" -> [t EXCEPT !.minimum=@+1]
                        [] change="mode" -> [t EXCEPT !.exact=TRUE] [] OTHER -> t
              expired == ~s.saved /\ ~C!Live(clock,"venue",t.until)
              r == Turn(s.c,SubmitAction(fresh,C!Now(clock,"venue")),FALSE)
              req == I!Start(I!Receive(I!Entry(10),3),3)
              rep == I!Respond(req,3,"replied",r.status)
          IN s'=[s EXCEPT !.stage=IF change#"none" THEN "conflict" ELSE "retry",
                          !.modeChanged=(change="mode"), !.clock=clock, !.saved=~expired, !.c=r.chain, !.ingress=rep,
                          !.ok=@ /\ r.framed /\ rep.payload=IF change#"none" THEN "conflict"
                              ELSE IF expired THEN "expired" ELSE "ok"]
Next == Depth \/ Submit \/ Retry \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
DirectSafety ==
    LET v == s.c.memory.venue
        r == s.c.memory.reserve
        t == Terms(s.k)
        start == Initial(s.k).venue
    IN /\ s.ok
       /\ v.cash>=0 /\ v.base>=0 /\ v.otherCash>=0 /\ v.otherBase>=0
       /\ ((s.saved /\ v.ticket[2]="paid") =>
                IF t.buy THEN v.base>=start.base+t.minimum /\ v.cash+t.amount>=start.cash
                ELSE v.base<start.base /\ v.base+t.amount>=start.base /\ v.cash>=start.cash+t.minimum
                     /\ (t.exact => v.base+t.amount=start.base))
       /\ \A i \in DOMAIN v.fills :
           LET f == v.fills[i]
           IN f.gross>0 /\ f.qty>0 /\ (IF t.buy THEN f.price<=t.limit ELSE f.price>=t.limit)
       /\ s.c = IF s.stage="view" THEN R!Start(Initial(s.k)) ELSE Expected(s.k,s.saved,IF s.mode="trap" THEN 3 ELSE 2)
       /\ R!Replays(Initial(s.k),Owners,Reduce,s.c)
       /\ v.cash+v.held+v.locked+v.otherCash+v.vault+v.treasury=r.cash
       /\ v.heldBase=start.heldBase /\ v.base+v.heldBase+v.otherBase=r.base /\ v.held=2000 /\ v.locked=500 /\ r.calls=0
NeverWalk == ~(s.saved /\ s.k="walk")
NeverFull == ~(s.saved /\ s.k="full")
NeverDepth == ~(s.saved /\ s.k="thin")
NeverShort == ~(s.saved /\ s.k="short")
NeverSell == ~(s.saved /\ s.k="sell")
NeverSellThin == ~(s.saved /\ s.k="sellThin")
NeverFloor == ~(s.saved /\ s.k="floor")
NeverCap == ~(s.saved /\ s.k="cap")
NeverDust == ~(s.saved /\ s.k="dust")
NeverEmpty == ~(s.saved /\ s.k="empty")
NeverMinimum == ~(s.saved /\ s.k="aboveMin")
NeverNet == ~(s.saved /\ s.k="belowNet")
NeverFunds == ~(s.stage="sent" /\ s.k="reserved")
NeverZero == ~(s.stage="sent" /\ s.k="zero")
NeverLost == ~(s.mode="lost" /\ s.ingress.status="done" /\ s.k="walk")
NeverRetry == ~(s.mode="lost" /\ s.stage="retry" /\ s.k="sell")
NeverConflict == ~(s.mode="lost" /\ s.stage="conflict" /\ s.k="short")
NeverRollback == ~(s.mode="trap" /\ s.stage="sent" /\ s.k="walk")
NeverRecovery == ~(s.mode="trap" /\ s.stage="retry" /\ s.k="walk")
NeverPartial == ~(s.saved /\ s.k="part")
NeverPartialFloor == ~(s.saved /\ s.k="partFloor")
NeverPartialMin == ~(s.saved /\ s.k="partMin")
NeverPartialFunds == ~(s.stage="sent" /\ s.k="partFunds")
NeverCapAt == ~(s.saved /\ s.k="capAt")
NeverFloorAt == ~(s.saved /\ s.k="floorAt")
NeverSelfBuy == ~(s.saved /\ s.k="buySelf")
NeverSelfSale == ~(s.saved /\ s.k="partSelf")
NeverExpiry == ~(s.stage="sent" /\ s.k="partExpiry")
NeverCutoffReplay == ~(s.k="part" /\ s.stage="retry" /\ s.mode="lost")
NeverCutoffTrap == ~(s.k="part" /\ s.stage="retry" /\ s.mode="trap")
NeverMode == ~(s.modeChanged /\ s.mode="lost")
NeverSpent == ~(s.stage="sent" /\ s.k="spent" /\ s.c.memory.venue.ticket[2]="paid"
                /\ s.c.memory.venue.cash=6749 /\ s.c.memory.venue.orders[1].mine)
NeverOneLeft == ~(s.stage="sent" /\ s.k="oneLeft" /\ s.c.memory.venue.ticket[2]="killed"
                  /\ s.c.memory.venue.orders=Initial("oneLeft").venue.orders)
=============================================================================
