--------------------------- MODULE MaturityQueue ---------------------------
EXTENDS Integers, Sequences
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES pair, day, n, ledger, note
vars == <<pair,day,n,ledger,note>>

\* Pinned SNS test_disburse_maturity_succeeds_with_multiple_operations:
\* 1,000,000 free. Three same-day requests of 50%, 50%, then 100%.
\* A second fixture submits the first two requests two days apart.
Start == 1000000
Count == IF pair THEN 2 ELSE 3
When(i) == IF pair /\ i=2 THEN 2 ELSE 0
Percent(i) == IF i=3 THEN 100 ELSE 50
Account(i) == IF i=2 THEN "controller" ELSE "receiver"
Expected(i) == <<500000,250000,250000>>[i]
Total(k) == <<0,500000,750000,1000000>>[k+1]
Done == Len(n.proofs)
Live == n.phase \in {"Sent","Unknown"}
Init ==
    /\ pair \in BOOLEAN /\ day=0 /\ ledger= <<>> /\ note="None"
    /\ n=[free |-> Start, held |-> 0, paid |-> 0, submitted |-> 0,
          queue |-> <<>>, proofs |-> <<>>, phase |-> "Ready",
          started |-> -1, retried |-> -1, active |-> 0, attempts |-> 0]

\* A request is idempotent by neuron and request ID. For acceptance,
\* the worst case after negative 5% modulation must cover a sample
\* transaction fee of 10,000. The actual mint in both fixtures is fee-free.
Request(mode) ==
    /\ n.submitted<Count /\ day=When(n.submitted+1)
    /\ (mode="Good" \/ (n.submitted=0 /\ mode \in {"Small","Outsider","Over"})
                         \/ (mode="Duplicate" /\ n.submitted=1))
    /\ LET i == IF mode="Duplicate" THEN 1 ELSE n.submitted+1
           p == CASE mode="Small" -> 1 [] mode="Over" -> 101 [] OTHER -> Percent(i)
           basis == IF Fault="OriginalBalance" THEN Start ELSE n.free
           amount == (basis*p) \div 100
           due == IF Fault="SharedClock" THEN 7 ELSE day+7
           item == [id |-> i, amount |-> amount, to |-> Account(i), due |-> due]
           allowed == /\ mode#"Outsider" \/ Fault="WrongOwner"
                      /\ i=n.submitted+1 \/ Fault="DuplicateDebit"
                      /\ p \in 1..100
                      /\ (amount*95) \div 100>=10000 \/ Fault="Tiny"
           next == [n EXCEPT !.submitted=@+1, !.free=@-amount, !.held=@+amount,
                             !.queue=Append(@,item)]
       IN /\ n'=IC!Commit(n,next,TRUE,allowed)
          /\ note'=IF ~allowed THEN mode ELSE IF mode="Good" THEN "None" ELSE "BadAdmission"
    /\ UNCHANGED <<pair,day,ledger>>

\* At most one active mint for this neuron. Other neurons are independent.
Tick ==
    /\ day<10
    /\ (n.submitted=Count \/ (pair /\ n.submitted=1 /\ day=0))
    /\ day'=CASE day=0 /\ pair -> 2 [] day<6 -> 6 [] OTHER -> day+1
    /\ UNCHANGED <<pair,n,ledger,note>>
Dispatch ==
    /\ n.phase="Ready" /\ n.queue # <<>>
    /\ LET chosen == IF Fault="SkipHead" /\ Len(n.queue)>1 THEN n.queue[2] ELSE Head(n.queue)
       IN /\ day>=chosen.due \/ Fault="Early"
          /\ n'=[n EXCEPT !.phase="Sent",!.started=day,!.active=chosen.id,!.attempts=1]
    /\ UNCHANGED <<pair,day,ledger,note>>

\* A definitive first failure guarantees no earlier request can commit.
\* It keeps the reservation in place for another service attempt.
Reset == [n EXCEPT !.phase="Ready",!.started=-1,!.retried=-1,!.active=0,!.attempts=0]
Decline ==
    /\ n.phase="Sent" /\ n.attempts=1 /\ Len(ledger)=Done
    /\ n'=Reset /\ note'="Declined"
    /\ UNCHANGED <<pair,day,ledger>>
Lose ==
    /\ n.phase="Sent" /\ note'="Lost"
    /\ n'=[n EXCEPT !.phase="Unknown",
                    !.free=IF Fault="FreeUnknown" THEN @+Head(n.queue).amount ELSE @]
    /\ UNCHANGED <<pair,day,ledger>>
Retry ==
    /\ n.phase="Unknown" /\ n.attempts=1
    /\ LET valid == day=n.started \/ Fault="ExpiredRetry"
           next == [n EXCEPT !.phase="Sent",!.retried=day,!.attempts=2]
       IN /\ n'=IC!Commit(n,next,TRUE,valid)
          /\ note'=IF valid THEN "Retried" ELSE "Expired"
    /\ UNCHANGED <<pair,day,ledger>>

\* Explicit mint peer. Posting and receiving proof are separate turns.
\* Only the sampled dispatch day is within the bounded deduplication
\* window. Authentic inclusion evidence remains usable after that window.
Wire(id,to,amount,t,memo) ==
    [source |-> "issuer", neuron |-> 1, request |-> id, to |-> to,
     amount |-> amount, fee |-> 0, created |-> t, memo |-> memo]
Ideal(i,t) == Wire(i,Account(i),Expected(i),t,i)
Post(a) ==
    /\ Live /\ a \in 1..n.attempts /\ day=n.started
    /\ LET item == Head(n.queue)
           to == IF Fault="SwapAddress" /\ Done=1 THEN Account(1) ELSE item.to
           memo == IF Fault="NewMemo" /\ a=2 /\ Len(ledger)>Done THEN n.active+10 ELSE n.active
           mint == Wire(n.active,to,item.amount,n.started,memo)
       IN ledger'=IF \E k \in DOMAIN ledger : ledger[k]=mint THEN ledger ELSE Append(ledger,mint)
    /\ UNCHANGED <<pair,day,n,note>>

\* k=0 is an unverified claim. An authentic but stale receipt also
\* fails because the exact intent, amount, account and time must match.
Receipt(k) ==
    /\ Live /\ k \in 0..Len(ledger)
    /\ LET exact == k>0 /\ ledger[k]=Ideal(n.active,n.started)
           valid == exact \/ (Fault="Forged" /\ k=0)
                          \/ (Fault="StaleProof" /\ k>0 /\ k<=Done)
           q == Head(n.queue).amount
           next == [Reset EXCEPT !.proofs=Append(@,k),!.paid=@+q,!.held=@-q,
                                !.queue=Tail(@),!.free=IF Fault="DebitAgain" THEN @-q ELSE @]
       IN \E ok \in BOOLEAN :
          /\ n'=IC!Commit(n,next,ok,valid)
          /\ note'=IF ~ok \/ valid THEN note ELSE IF k=0 THEN "Unverified" ELSE "Stale"
    /\ UNCHANGED <<pair,day,ledger>>
Next == Tick \/ Dispatch \/ Decline \/ Lose \/ Retry
        \/ (\E mode \in {"Good","Small","Outsider","Over","Duplicate"}: Request(mode))
        \/ (\E a \in {1,2}: Post(a)) \/ (\E k \in 0..Len(ledger): Receipt(k))
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

QueueSafe ==
    /\ note#"BadAdmission"
    /\ n.submitted \in 0..Count /\ Done<=n.submitted
    /\ n.free=Start-Total(n.submitted) /\ n.paid=Total(Done)
    /\ n.free+n.held+n.paid=Start
    /\ Len(n.queue)=n.submitted-Done
    /\ \A k \in DOMAIN n.queue :
        LET i == Done+k
        IN n.queue[k]=[id |-> i,amount |-> Expected(i),to |-> Account(i),due |-> When(i)+7]
    /\ (Live => n.queue # <<>> /\ n.active=Done+1 /\ n.started>=When(n.active)+7)
    /\ (n.attempts=2 => n.retried=n.started)
    /\ (n.attempts=2 => n.started>=When(n.active)+7)
    /\ Len(ledger) \in Done..(IF Live THEN Done+1 ELSE Done)
    /\ \A k \in DOMAIN ledger :
         /\ ledger[k]=Ideal(k,ledger[k].created)
         /\ ledger[k].created>=When(k)+7
         /\ (k>Done => ledger[k].created=n.started)
    /\ \A k \in DOMAIN n.proofs : n.proofs[k]=k

NeverThree == ~(~pair /\ n.submitted=3 /\ day=0 /\ n.free=0 /\ n.held=1000000)
NeverSNS == ~(~pair /\ Done=3 /\ day=7 /\ note="None"
              /\ ledger= <<Ideal(1,7),Ideal(2,7),Ideal(3,7)>>)
NeverStaggered == ~(pair /\ Done=2 /\ day=9 /\ ledger= <<Ideal(1,7),Ideal(2,9)>>)
NeverRefused == ~(note="Outsider" /\ n.free=Start)
NeverSmall == ~(note="Small" /\ n.free=Start)
NeverDuplicate == ~(note="Duplicate" /\ n.free=500000 /\ n.held=500000)
NeverBothDue == ~(pair /\ day=9 /\ n.phase="Unknown" /\ Done=0 /\ Len(ledger)=1 /\ n.held=750000)
NeverRecovered == ~(pair /\ note="Retried" /\ Done=2 /\ n.free=250000)
NeverExpired == ~(pair /\ note="Expired" /\ Done=2 /\ ledger= <<Ideal(1,7),Ideal(2,9)>>)
NeverStale == ~(note="Stale" /\ Done=1 /\ Len(ledger)=1 /\ n.active=2)
NeverDeclined == ~(pair /\ note="Declined" /\ Done=2 /\ n.paid=750000)
============================================================================
