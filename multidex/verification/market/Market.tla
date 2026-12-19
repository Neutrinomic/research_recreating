------------------------------ MODULE Market ------------------------------
EXTENDS Naturals, Sequences, FiniteSets
IC == INSTANCE ICRules
I == INSTANCE ICIngress
Q == INSTANCE ICQuery
R == INSTANCE Rechain
CONSTANT Fault
VARIABLE s
vars == <<s>>

\* One market's global fill IDs have a gap. Base quantities use tenths
\* here, prices use integer quote ticks, one time unit is one second.
Trade(i,t,p,q) == [id |-> i, at |-> t, price |-> p, amount |-> q]
Fill(i,m,t,p,q) == [trade |-> Trade(i,t,p,q), market |-> m,
                    gross |-> (p*q) \div 10, key |-> 700+i, owner |-> i % 2]
T1 == Trade(1,59,101,3)
T2 == Trade(2,59,81,4)
T3 == Trade(3,59,103,6)
T4 == Trade(4,60,97,7)
T5 == Trade(5,60,102,4)
T6 == Trade(6,86459,96,5)
Initial == [tape |-> <<Fill(1,1,59,101,3), Fill(2,2,59,81,4), Fill(3,1,59,103,6),
                      Fill(4,1,60,97,7), Fill(5,1,60,102,4)>>]
Added == Fill(6,1,86459,96,5)
Owners == <<"tape">>
Reduce(owner,d,a) == IF a.trade.id = Len(d)+1 THEN R!Accept(Append(d,a))
                     ELSE R!Refuse("duplicate")
Committed == Len(s.chain.history) = 1

\* The first result keeps its own as-of time for the 24-hour fields.
\* A later call can move the lower boundary through time 59.
Session(m,w,who,g) == [market |-> m, width |-> w, user |-> who, serial |-> g]
Original == Session(1,60,1,1)
Bar(t,o,h,l,c,v) == [at |-> t, open |-> o, high |-> h, low |-> l, close |-> c, volume |-> v]
Larger(x,y) == IF x > y THEN x ELSE y
Smaller(x,y) == IF x < y THEN x ELSE y
RECURSIVE Sum(_)
Sum(xs) == IF xs = <<>> THEN 0 ELSE Head(xs) + Sum(Tail(xs))
Total(seq,field) == Sum([i \in DOMAIN seq |-> seq[i][field]])
RECURSIVE Candles(_,_)
Candles(xs,w) ==
    IF xs = <<>> THEN <<>>
    ELSE LET i == Len(xs)
             bars == Candles(SubSeq(xs,1,i-1),w)
             n == Len(bars)
             x == xs[i].trade
             start == ((x.at + (IF Fault = "boundary" THEN 1 ELSE 0)) \div w) * w
             prev == IF n = 0 THEN Bar(0,0,0,0,0,0) ELSE bars[n]
             vol == IF Fault = "base" THEN xs[i].gross ELSE x.amount
         IN IF n = 0 \/ prev.at # start
            THEN Append(bars,Bar(start,x.price,x.price,x.price,x.price,vol))
            ELSE [bars EXCEPT ![n] = Bar(start,prev.open,Larger(prev.high,x.price),
                Smaller(prev.low,x.price),IF Fault = "ties" THEN prev.close ELSE x.price,
                prev.volume + vol)]

\* Each IC query captures one read-only image. No call sees a future
\* action. Only a separate, accepted update changes the recorded tape.
Image(chain) == [venue |-> Q!Image(1,TRUE,chain.memory)]
Page(chain,c,after,through,limit,now) ==
    LET q == Q!Enter("Spec",Image(chain),"query","venue",c.user,"ordinary")
        all == q.work.tape
        belongs(i) == i = 0 \/ (i \in DOMAIN all /\ all[i].market = c.market)
        valid == belongs(after) /\ belongs(through) /\ (through = 0 \/ after <= through)
        stop == IF through = 0 THEN Len(all) ELSE through
        xs == SelectSeq(SubSeq(all,1,Smaller(Len(all),stop)),LAMBDA t:
                         t.market = c.market \/ Fault = "foreign")
        more == SelectSeq(xs,LAMBDA t: t.trade.id > after \/
                              (Fault = "repeat" /\ t.trade.id = after))
        slice == SubSeq(more,1,Smaller(limit,Len(more)))
        public == [i \in DOMAIN slice |-> IF Fault = "private" THEN slice[i] ELSE slice[i].trade]
        day == SelectSeq(xs,LAMBDA t:
                    (t.trade.at+86400 >= now /\ (Fault # "day" \/ t.trade.at+86400 > now))
                    /\ t.trade.at <= now)
        bars == Candles(xs,c.width)
        first == IF Len(bars) <= 2 \/ Fault = "cap" THEN 1 ELSE Len(bars)-1
        gross == IF Fault = "round"
                 THEN Sum([i \in DOMAIN day |-> day[i].trade.price * day[i].trade.amount]) \div 10
                 ELSE Total(day,"gross")
        stats == [asof |-> now, volume |-> gross, open |-> IF day = <<>> THEN 0 ELSE day[1].trade.price,
                  last |-> IF xs = <<>> THEN 0 ELSE xs[Len(xs)].trade.price,
                  candles |-> SubSeq(bars,first,Len(bars))]
    IN [valid |-> valid \/ Fault = "cursor", market |-> c.market,width |-> c.width, stats |-> stats,
        rows |-> public, high |-> IF xs = <<>> THEN 0 ELSE xs[Len(xs)].trade.id,
        next |-> IF slice = <<>> THEN after ELSE slice[Len(slice)].trade.id,
        more |-> Len(more) > limit]

\* Independent expected tape and metrics. The latest two occupied
\* buckets stand for the actor's cap of 100. No empty buckets are added.
Expected(c,added,now) ==
    LET a == c.market = 1
        b == c.market = 2
        old == now = 86459
        tail == Bar(86400,96,96,96,96,5)
        x == Bar(0,101,103,101,103,9)
        y == Bar(60,97,102,97,102,11)
        both == Bar(0,101,103,97,102,20)
        bars == CASE b -> <<Bar(0,81,81,81,81,4)>>
                  [] ~a -> <<>>
                  [] c.width = 300 -> IF added THEN <<both,tail>> ELSE <<both>>
                  [] added -> <<y,tail>>
                  [] OTHER -> <<x,y>>
        stats == [asof |-> now,
            volume |-> IF a THEN (IF old THEN 198 ELSE 107) + (IF added THEN 48 ELSE 0)
                       ELSE IF b /\ old THEN 32 ELSE 0,
            open |-> IF a THEN (IF old THEN 101 ELSE 97) ELSE IF b /\ old THEN 81 ELSE 0,
            last |-> IF a THEN (IF added THEN 96 ELSE 102) ELSE IF b THEN 81 ELSE 0,
            candles |-> bars]
        rows == IF a THEN <<T1,T3,T4,T5>> \o (IF added THEN <<T6>> ELSE <<>>)
                ELSE IF b THEN <<T2>> ELSE <<>>
    IN [scope |-> c, stats |-> stats, rows |-> rows,
        high |-> IF a THEN (IF added THEN 6 ELSE 5) ELSE IF b THEN 2 ELSE 0]

\* Group exact levels in best-first order. Bucket edges are rounded
\* outwards; copying a group uses its best real price, never the edge.
Level(p,n) == [price |-> p, amount |-> n]
Bids == <<Level(99,2),Level(98,3),Level(95,4),Level(89,1)>>
Asks == <<Level(101,6),Level(102,3),Level(105,7),Level(109,2)>>
Edge(p,g,bid) ==
    LET down == IF Fault = "side" THEN ~bid ELSE bid
    IN ((p + (IF down THEN 0 ELSE g-1)) \div g)*g
RECURSIVE Group(_,_,_)
Group(xs,g,bid) ==
    IF xs = <<>> THEN <<>>
    ELSE LET p == xs[1].price
             edge == Edge(p,g,bid)
             members == SelectSeq(xs,LAMBDA t: Edge(t.price,g,bid) = edge)
             row == [edge |-> edge, copy |-> IF Fault = "copy" THEN edge ELSE p,
                     lo |-> IF bid THEN members[Len(members)].price ELSE p,
                     hi |-> IF bid THEN p ELSE members[Len(members)].price,
                     quantity |-> IF Fault = "quantity" THEN xs[1].amount ELSE Total(members,"amount")]
             rest == SubSeq(xs,Len(members)+1,Len(xs))
         IN <<row>> \o Group(rest,g,bid)
GroupsOK(xs,rows,g,bid) ==
    /\ Total(xs,"amount") = Total(rows,"quantity")
    /\ \A i \in DOMAIN rows :
       LET r == rows[i]
           inside(t) == IF bid THEN r.edge <= t.price /\ t.price < r.edge+g
                        ELSE t.price <= r.edge /\ r.edge < t.price+g
           slice == SelectSeq(xs,inside)
       IN /\ r.edge % g = 0 /\ Len(slice) > 0
          /\ r.copy = slice[1].price /\ r.quantity = Total(slice,"amount")
          /\ r.lo = (IF bid THEN slice[Len(slice)].price ELSE slice[1].price)
          /\ r.hi = (IF bid THEN slice[1].price ELSE slice[Len(slice)].price)
          /\ i = 1 \/ (IF bid THEN rows[i-1].edge > r.edge ELSE rows[i-1].edge < r.edge)

Init ==
    s = [stage |-> "begin", chain |-> R!Start(Initial), update |-> I!Receive(I!Entry(86460),86459),
         first |-> <<>>, pinned |-> FALSE, old |-> <<>>, active |-> Original, pending |-> {},
         captured |-> FALSE, panel |-> <<>>, visible |-> 0, event |-> "start", ok |-> TRUE]
AppendFill ==
    /\ s.stage \in {"begin","paging"} /\ I!CanStart(s.update,86459)
    /\ \E fits \in BOOLEAN :
       LET r == R!Dispatch(s.chain,Owners,Added,Reduce,TRUE,FALSE)
           written == IC!Commit(s.chain,r.state,TRUE,fits \/ Fault = "trap")
           response == I!Respond(I!Start(s.update,86459),86459,IF fits THEN "replied" ELSE "rejected",6)
       IN s' = [s EXCEPT !.chain = written, !.update = response, !.event = "updated"]
FirstPage ==
    /\ s.stage = "begin"
    /\ LET p == Page(s.chain,Original,0,0,3,86459)
       IN s' = [s EXCEPT !.stage = "paging", !.first = p, !.pinned = Committed, !.event = "first",
               !.ok = p.valid /\ p.more /\ p.next = 4 /\ p.high = (IF Committed THEN 6 ELSE 5)]
TailPage ==
    /\ s.stage = "paging"
    /\ LET a == s.first
           b == Page(s.chain,Original,a.next,IF Fault = "pin" THEN 0 ELSE a.high,3,86460)
           merged == [scope |-> Original, stats |-> IF Fault = "rolling" THEN b.stats ELSE a.stats,
                      rows |-> a.rows \o b.rows, high |-> b.high]
       IN s' = [s EXCEPT !.stage = "ready", !.old = merged, !.pending = {1},
               !.ok = b.valid /\ ~b.more /\ b.high = a.high /\ b.next = a.high,
               !.event = "merged"]
BadCursor ==
    /\ s.stage = "begin"
    /\ \E pair \in {<<2,5>>,<<1,2>>,<<4,3>>,<<7,0>>} :
       LET bad == Page(s.chain,Original,pair[1],pair[2],3,86459)
       IN s' = [s EXCEPT !.stage = "done", !.event = "badCursor", !.ok = ~bad.valid]
Depth ==
    /\ s.stage = "begin"
    /\ \E g \in {1,5,20,200} :
       LET bids == Group(Bids,g,TRUE)
           asks == Group(Asks,g,FALSE)
           spread == IF Fault = "spread" THEN asks[1].edge - bids[1].edge ELSE Asks[1].price - Bids[1].price
       IN s' = [s EXCEPT !.stage = "done", !.event = IF g=1 THEN "exact" ELSE IF g=200 THEN "wide" ELSE "group",
               !.ok = GroupsOK(Bids,bids,g,TRUE) /\ GroupsOK(Asks,asks,g,FALSE) /\ spread = 2]

\* A switch retires the old generation even on an A-B-A visit. The
\* second request uses one larger page. Its response can arrive first.
Switch ==
    /\ s.stage = "ready"
    /\ \E target \in {Session(2,60,1,2),Session(1,300,1,2),Session(1,60,0,2),
                       Session(1,60,1,3),Session(3,60,1,2)} :
       s' = [s EXCEPT !.stage = "changed", !.active = target, !.pending = @ \cup {2},
             !.panel = IF Fault = "retain" THEN @ ELSE <<>>,
             !.visible = 0, !.event = "changed"]
Response ==
    /\ \E k \in s.pending, mode \in {"success","failure","market","interval"} :
       LET c == IF k=1 THEN Original ELSE s.active
           stale == c # s.active
           route == IF mode = "market" THEN [c EXCEPT !.market = 2] ELSE
                    IF mode = "interval" THEN [c EXCEPT !.width = 300] ELSE c
           wrong == route # c
           q == Page(s.chain,route,0,0,6,86460)
           fresh == [scope |-> route, stats |-> q.stats, rows |-> q.rows, high |-> q.high]
           body == IF k=1 /\ ~wrong THEN s.old ELSE fresh
           receive == ~stale \/ (Fault = "late" /\ mode = "success")
                       \/ (Fault = "lateError" /\ mode = "failure")
                       \/ (Fault = "aba" /\ c.market=s.active.market /\ c.width=s.active.width
                           /\ c.user=s.active.user)
           success == mode # "failure" /\ (~wrong \/ Fault = "acceptScope")
           expected == mode # "failure" /\ ~wrong
           result == IF success THEN body ELSE <<>>
       IN s' = [s EXCEPT !.pending = @ \ {k}, !.panel = IF receive THEN result ELSE @,
              !.visible = IF stale THEN @ ELSE IF expected THEN k ELSE 0,
              !.event = CASE stale /\ mode="failure" -> "lateError"
                        [] stale -> "late" [] wrong -> "wrong" [] success -> "shown" [] OTHER -> "failed"]

Next == AppendFill \/ FirstPage \/ TailPage \/ BadCursor \/ Depth \/ Switch \/ Response \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
MarketSafety ==
    /\ s.ok
    /\ Committed = (s.update.status = "replied")
    /\ R!Replays(Initial,Owners,Reduce,s.chain)
    /\ s.stage \in {"ready","changed"} => s.old = Expected(Original,s.pinned,86459)
    /\ s.panel = CASE s.visible = 1 -> Expected(Original,s.pinned,86459)
                     [] s.visible = 2 -> Expected(s.active,Committed,86460)
                     [] OTHER -> <<>>

NeverGroup == ~(s.event="group")
NeverExact == ~(s.event="exact")
NeverWide == ~(s.event="wide")
NeverCursor == ~(s.event="badCursor")
NeverTrap == ~(s.update.status="rejected" /\ s.visible=1)
NeverPinned == ~(s.event="merged" /\ ~s.pinned /\ Committed /\ s.old.high=5)
NeverFull == ~(s.visible=1 /\ s.pinned /\ s.panel.high=6)
NeverWindow == ~(s.visible=1 /\ s.panel.stats.volume=198)
NeverMarket == ~(s.visible=2 /\ s.active.market=2 /\ s.panel.stats.volume=0 /\ s.panel.stats.last=81)
NeverEmpty == ~(s.visible=2 /\ s.active.market=3 /\ s.panel.rows = <<>>)
NeverInterval == ~(s.visible=2 /\ s.active.width=300 /\ Committed /\ Len(s.panel.stats.candles)=2)
NeverGuest == ~(s.visible=2 /\ s.active.user=0 /\ s.panel.scope.user=0)
NeverLate == ~(s.visible=2 /\ s.event="late" /\ s.active.market=2)
NeverLateError == ~(s.visible=2 /\ s.event="lateError" /\ s.active.width=300)
NeverABA == ~(s.visible=2 /\ s.active.serial=3 /\ s.event="late" /\ ~s.pinned /\ Committed)
NeverFailed == ~(s.visible=0 /\ s.event="failed")
NeverWrong == ~(s.visible=0 /\ s.event="wrong")
=============================================================================
