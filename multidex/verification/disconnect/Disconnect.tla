------------------------------ MODULE Disconnect ------------------------------
EXTENDS Naturals, Sequences
R == INSTANCE Rechain
IC == INSTANCE ICRules
Clock == INSTANCE ICClock
CONSTANT Fault
VARIABLES chain, clock, paused, acted, kept, note, correct
vars == <<chain, clock, paused, acted, kept, note, correct>>
Now == Clock!Now(clock, "venue")

\* Legacy checkpoint. Alice has two asks on X and Y, each holding two
\* lots. Bob holds one lot of Y. Alice has another free lot of Y.
Ids == 1..4
Alice == {1,2,4}
Legacy == [orders |-> [hard |-> <<5,0,0,0>>, open |-> <<2,2,1,0>>,
                       sold |-> <<0,0,0,0>>, freeX |-> 0, freeY |-> 1,
                       entered |-> FALSE]]
Inactive == [window |-> 0, cutoff |-> 0, fires |-> 0, generation |-> 0]
Initial == [orders |-> Legacy.orders, lease |-> Inactive]
Owners == <<"orders","lease">>
Bound == "lease" \in DOMAIN chain.memory
Book == chain.memory.orders
Lease == IF Bound THEN chain.memory.lease ELSE Inactive
Clamp(n) == IF n < 5 THEN 5 ELSE IF n > 86400 THEN 86400 ELSE n
Arm(d,t,n) == [d EXCEPT !.window = Clamp(n), !.cutoff = t + Clamp(n)]
Off(d) == [d EXCEPT !.window = 0, !.cutoff = 0, !.generation = @ + 1]
Close(d,i) ==
    LET q == d.open[i]
    IN [d EXCEPT !.open[i] = 0, !.freeX = IF i = 1 THEN @ + q ELSE @,
                 !.freeY = IF i \in {2,4} THEN @ + q ELSE @]
Due(cutoff,t) == cutoff # 0 /\ t >= cutoff
Hard(d,i,t) == d.hard[i] # 0 /\ t >= d.hard[i]
Work == Due(Lease.cutoff,Now) \/ (\E i \in Ids : Book.open[i] > 0 /\ Hard(Book,i,Now))
Sweep(d,a) ==
    LET fire == Due(a.cutoff,a.at)
        RECURSIVE Visit(_, _)
        Visit(m,i) ==
            IF i > 4 THEN m
            ELSE LET close == Hard(m,i,a.at)
                      \/ (fire /\ (i \in Alice \/ Fault = "foreign")
                          /\ (i # 2 \/ Fault # "partial"))
                 IN Visit(IF close THEN Close(m,i) ELSE m,i+1)
    IN Visit(d,1)

\* Separate reducers. The router binds lease and order facts from one
\* snapshot. Neither can observe the other's proposed post-state.
OrderRule(d,a) ==
    CASE a.op = "timer" -> Sweep(d,a)
      [] a.op = "entry" -> [d EXCEPT !.entered = TRUE, !.open[4] = 1, !.freeY = @ - 1]
      [] a.op = "cancel" -> Close(d,1)
      [] a.op = "take" /\ d.open[a.id] > 0 ->
            [d EXCEPT !.open[a.id] = @ - 1, !.sold[a.id] = @ + 1]
      [] a.op = "off" /\ Fault = "hard" -> [d EXCEPT !.hard[1] = 0]
      [] OTHER -> d
TimerRule(l,a) ==
    LET renew == a.op = "entry" \/ (a.op = "cancel" /\ a.canCancel)
                 \/ (Fault = "passive" /\ a.op = "take") \/ Fault = a.op
    IN CASE a.op = "timer" /\ Due(l.cutoff,a.at) -> [Off(l) EXCEPT !.fires = @ + 1]
          [] a.op = "arm" -> [Arm(l,a.at,a.seconds) EXCEPT !.generation = @ + 1]
          [] a.op = "off" \/ (a.op = "intruder" /\ Fault = "disarm") -> Off(l)
          [] OTHER -> IF renew /\ l.window > 0 THEN Arm(l,a.at,l.window) ELSE l
Reduce(owner,d,a) ==
    IF owner = "lease" /\ a.op \in {"arm","off"}
       /\ ((a.expected # d.generation /\ Fault # "generation") \/ Due(d.cutoff,a.at)
           \/ (a.op = "off" /\ d.window = 0))
    THEN R!Refuse("stale or inactive")
    ELSE IF a.rejected /\ Fault # a.op /\ ~(a.op = "intruder" /\ Fault = "disarm")
    THEN R!Refuse("no admission")
    ELSE R!Accept(IF owner = "orders" THEN OrderRule(d,a) ELSE TimerRule(d,a))
Submit(c,op,t,n,i,expected) ==
    LET cutoff == c.memory.lease.cutoff
        b == c.memory.orders
        a == [op |-> op, at |-> t, seconds |-> n, id |-> i, cutoff |-> cutoff, expected |-> expected,
              canCancel |-> b.open[1] > 0 /\ ~Hard(b,1,t) /\ ~Due(cutoff,t),
              rejected |-> op \in {"replay","reject","intruder"} \/ (op = "entry" /\ b.entered)]
    IN R!Dispatch(c,Owners,a,Reduce,TRUE,FALSE)

Init ==
    /\ chain = R!Start(Legacy) /\ clock = Clock!Start({"venue"},0)
    /\ paused = FALSE /\ acted = FALSE /\ kept = FALSE
    /\ note = "start" /\ correct = TRUE
Bind ==
    /\ ~Bound
    /\ chain' = R!Start([orders |-> Book, lease |-> IF Fault = "legacy" THEN Arm(Inactive,0,5)
                                                   ELSE Inactive])
    /\ note' = "bound" /\ UNCHANGED <<clock,paused,acted,kept,correct>>
Activate ==
    /\ Bound /\ Len(chain.history) = 0
    /\ \E n \in {0,4,5,86401} : chain' = Submit(chain,"arm",0,n,1,0).state
    /\ note' = "startLease" /\ UNCHANGED <<clock,paused,acted,kept,correct>>

\* Independent pre-state rule. Compare every lot, including Bob's,
\* against the initial fixed hard date, owner and requested operation.
Valid(op,i,result,after) ==
    LET b == after.memory.orders
        l == after.memory.lease
        due == Lease.cutoff > 0 /\ Now >= Lease.cutoff
        swept == due \/ (Book.open[1] > 0 /\ Now >= 5)
        control == op \in {"arm","off"}
        blocked == op \in {"replay","reject","intruder"} \/ (op = "entry" /\ Book.entered)
                   \/ (control /\ due) \/ (op = "off" /\ Lease.window = 0)
        clear == due \/ op = "off"
        extend == (op = "entry" /\ ~blocked) \/ (op = "cancel" /\ Book.open[1] > 0 /\ Now < 5)
        window == IF clear THEN 0 ELSE IF op = "arm" THEN 5 ELSE Lease.window
        nextEnd == IF window = 0 THEN 0
                   ELSE IF op = "arm" \/ extend THEN Now + window ELSE Lease.cutoff
        base == Len(chain.history) + (IF swept THEN 1 ELSE 0)
        added == ~blocked /\ op # "timer"
    IN      /\ result.kind = (IF blocked THEN "refusal" ELSE "commit")
            /\ Len(after.history) = base + (IF added THEN 1 ELSE 0)
            /\ (swept => after.history[base].op = "timer" /\ after.history[base].at = Now)
            /\ (added => after.history[base+1].op = op)
            /\ (blocked /\ ~swept => after = chain)
            /\ l.generation = Lease.generation + (IF due \/ (control /\ added) THEN 1 ELSE 0)
            /\ l.window = window /\ l.cutoff = nextEnd
            /\ l.fires = Lease.fires + (IF due THEN 1 ELSE 0)
            /\ \A j \in Ids :
                LET close == (j = 1 /\ (Now >= 5 \/ op = "cancel")) \/ (j # 3 /\ due)
                    fill == op = "take" /\ i = j /\ ~close /\ Book.open[j] # 0
                    left == IF close THEN 0 ELSE Book.open[j] - (IF fill THEN 1 ELSE 0)
                IN /\ b.open[j] = left + (IF op = "entry" /\ added /\ j = 4 THEN 1 ELSE 0)
                   /\ b.sold[j] = Book.sold[j] + (IF fill THEN 1 ELSE 0)

\* A due sweep commits its own record. The following instruction uses
\* the caller's original generation against the newly committed lease.
Decide(c,op,i) ==
    LET expected == IF op \in {"arm","off"} THEN Lease.generation ELSE 0
        r == Submit(c,op,Now,5,i,expected)
        next == IC!Commit(c,r.state,r.kind = "commit",TRUE)
        installed == CASE Fault = "split" /\ op = "timer" -> [next EXCEPT !.memory.lease = Lease]
                       [] Fault = "rollback" /\ r.kind = "refusal" -> chain
                       [] OTHER -> next
    IN /\ chain' = installed
       /\ correct' = Valid(op,i,r,installed)
       /\ note' = IF op = "arm" /\ r.kind = "refusal" THEN "staleArm" ELSE op
       /\ UNCHANGED <<paused,clock,kept>>
Run(op,i) ==
    IF Work /\ op # "timer" /\ ~(Fault = "late" /\ op = "take" /\ i = 2 /\ Lease.cutoff = Now)
       /\ ~(Fault = "revive" /\ op = "entry" /\ Due(Lease.cutoff,Now))
    THEN LET sweep == Submit(chain,"timer",Now,5,1,0)
         IN Decide(IC!Commit(chain,sweep.state,sweep.kind = "commit",TRUE),op,i)
    ELSE Decide(chain,op,i)

Tick ==
    /\ Len(chain.history) > 0 /\ Now < 86405
    /\ LET t == CASE Now = 0 -> 4 [] Now = 4 -> 5 [] Now = 5 -> 9
                  [] Now = 9 -> 10 [] Now = 10 -> 86400 [] OTHER -> 86405
       IN clock' = Clock!Advance(clock,"venue",t)
    /\ acted' = FALSE /\ note' = "tick"
    /\ UNCHANGED <<chain,paused,correct,kept>>
Serve ==
    /\ Work /\ ~(paused /\ Fault = "stall")
    /\ Run("timer",1) /\ UNCHANGED acted
Pause ==
    /\ Now = 4 /\ ~acted /\ ~paused
    /\ paused' = TRUE /\ acted' = TRUE /\ note' = "pause"
    /\ UNCHANGED <<clock,chain,correct,kept>>
User ==
    /\ ~acted /\ Now \in {4,5,9} /\ acted' = TRUE
    /\ \E op \in IF Now = 4 THEN {"replay","reject","intruder","off","cancel","entry"}
                 ELSE IF Now = 5 THEN {"entry","arm","off"} ELSE {"entry"} :
         /\ ~paused \/ op \in {"off","arm"}
         /\ Run(op,1)
Take ==
    /\ ~acted /\ ~paused /\ Now \in {4,5,9} /\ acted' = TRUE
    /\ \E i \in {1,2} : Run("take",i)
RECURSIVE Rebuild(_)
Rebuild(n) ==
    IF n = 0 THEN R!Start(Initial)
    ELSE LET a == chain.history[n] IN Submit(Rebuild(n-1),a.op,a.at,a.seconds,a.id,a.expected).state
Keep ==
    /\ ~acted /\ ~kept /\ Now \in {4,5,9}
    /\ LET c == Rebuild(Len(chain.history))
       IN chain' = IF Fault = "keep" /\ Lease.window > 0
                   THEN [c EXCEPT !.memory.lease.cutoff = Now + Lease.window] ELSE c
    /\ correct' = (chain' = chain) /\ kept' = TRUE /\ acted' = TRUE /\ note' = "keep"
    /\ UNCHANGED <<clock,paused>>
Next == Bind \/ Activate \/ Tick \/ Serve \/ Pause \/ User \/ Take \/ Keep \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
FairSpec == Spec /\ WF_vars(Tick) /\ WF_vars(Serve)
WalletSafe ==
    /\ correct
    /\ Book.hard = <<5,0,0,0>>
    /\ Book.open[3] = 1 /\ Book.sold[3] = 0
    /\ Book.freeX + Book.open[1] + Book.sold[1] = 2
    /\ Book.freeY + Book.open[2] + Book.open[4] + Book.sold[2] + Book.sold[4] = 3
    /\ Book.freeX \in 0..2 /\ Book.freeY \in 0..3
    /\ (Lease.window = 0) = (Lease.cutoff = 0)
    /\ (Lease.window = 0 \/ Lease.window \in 5..86400)
    /\ (Len(chain.history) = 0 => Book = Legacy.orders /\ Lease = Inactive)
    /\ (Len(chain.history) = 1 =>
          Lease.generation = 1 /\ Lease.cutoff = (IF chain.history[1].seconds = 86401 THEN 86400 ELSE 5))
    /\ (Bound => R!Replays(Initial,Owners,Reduce,chain))
Cleanup == Work ~> ~Work

NeverDefault == ~(Bound /\ note = "bound" /\ Lease = Inactive /\ Book = Legacy.orders)
NeverZero == ~(note = "startLease" /\ chain.history[1].seconds = 0 /\ Lease.window = 5)
NeverExact == ~(Now = 5 /\ note = "take" /\ Lease.fires = 1 /\ Book.open[2] = 0
                /\ Book.sold[2] = 0 /\ Len(chain.history) = 3 /\ chain.history[2].op = "timer"
                /\ chain.history[3].id = 2)
NeverPartial == ~(Now = 5 /\ Lease.fires = 1 /\ Book.sold[2] = 1 /\ Book.freeY = 2)
NeverHard == ~(Now = 5 /\ note = "take" /\ Book.entered /\ Lease.cutoff = 9
               /\ Book.open[1] = 0 /\ Book.open[2] = 2 /\ chain.history[Len(chain.history)].id = 1)
NeverDisarm == ~(Now = 5 /\ Lease.window = 0 /\ Lease.fires = 0 /\ Book.open[1] = 0 /\ Book.open[2] = 2
                 /\ chain.history[2].op = "off" /\ chain.history[2].at = 4)
NeverBeforeEntry == ~(Now = 5 /\ note = "entry" /\ Lease.fires = 1 /\ Book.open[4] = 1
                      /\ Lease.window = 0 /\ Len(chain.history) = 3 /\ chain.history[2].op = "timer")
NeverClamp == ~(Now = 86400 /\ note = "timer" /\ Lease.fires = 1
                /\ Len(chain.history) = 2 /\ chain.history[1].seconds = 86401)
NeverIntruder == ~(Now = 4 /\ note = "intruder" /\ Lease.cutoff = 5)
NeverCancel == ~(Now = 4 /\ note = "cancel" /\ Lease.cutoff = 9 /\ Book.freeX = 2)
NeverOldDeadline == ~(Now = 5 /\ note = "timer" /\ Book.entered /\ Lease.cutoff = 9
                     /\ Book.open = <<0,2,1,1>> /\ Lease.fires = 0)
NeverReplay == ~(Now = 4 /\ note = "replay" /\ Lease.cutoff = 5)
NeverRejected == ~(Now = 4 /\ note = "reject" /\ Lease.cutoff = 5)
NeverRebuilt == ~(Now = 5 /\ kept /\ note = "keep" /\ Lease.cutoff = 9 /\ Book.entered)
NeverRenewed == ~(Now = 9 /\ Lease.fires = 1 /\ Book.entered /\ Book.open[4] = 0 /\ Book.open[2] = 0
                  /\ chain.history[2].op = "entry" /\ chain.history[2].at = 4)
NeverPaused == ~(Now = 9 /\ paused /\ note = "timer" /\ Len(chain.history) = 2 /\ Lease.fires = 1 /\ Book.freeX = 2 /\ Book.freeY = 3)
NeverStaleArm == ~(Now = 5 /\ paused /\ note = "staleArm" /\ Lease.generation = 2
                   /\ Lease.window = 0 /\ Lease.fires = 1 /\ Book.freeX = 2 /\ Book.freeY = 3
                   /\ Len(chain.history) = 2 /\ chain.history[2].op = "timer" /\ chain.history[2].at = 5)
NeverPausedArm == ~(Now = 5 /\ paused /\ note = "arm" /\ Lease.generation = 3 /\ Lease.cutoff = 10
                    /\ Len(chain.history) = 3 /\ chain.history[2].op = "timer" /\ chain.history[3].expected = 2)
=============================================================================
