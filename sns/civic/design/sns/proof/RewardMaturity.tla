-------------------------- MODULE RewardMaturity --------------------------
EXTENDS Integers, Sequences
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES n, day, ledger, lost, refused
vars == <<n,day,ledger,lost,refused>>

\* One neuron owns 20 units of unminted maturity. One further award may
\* arrive while a request is pending. A regular stake is a distinct asset.
\* A unit transfer fee is used only for the SNS worst-case minimum check.
\* Maturity modulation is disabled. A successful mint has no transfer fee.
Init ==
    /\ n = [free |-> 20, staked |-> 0, moved |-> FALSE, deferred |-> FALSE, dissolved |-> FALSE,
            amount |-> 0, due |-> 0, minted |-> 0, bonus |-> 0, claimant |-> "owner",
            status |-> "Idle", attempts |-> 0]
    /\ day=0 /\ ledger= <<>> /\ lost=FALSE /\ refused=FALSE
Portion(p) == (n.free*p) \div 100
\* Only staked maturity contributes voting weight. It reverts on unlock
\* without a wallet credit or a transfer from the real stake account.
Stake(p) ==
    /\ ~n.moved /\ ~n.dissolved /\ Portion(p)>0
    /\ n' = [n EXCEPT !.staked = Portion(p), !.free = @-Portion(p), !.moved = TRUE]
    /\ UNCHANGED <<day,ledger,lost,refused>>
Dissolve ==
    /\ ~n.dissolved
    /\ n' = [n EXCEPT !.free = @ + n.staked, !.dissolved = TRUE,
                       !.staked = IF Fault="UnlockTwice" THEN @ ELSE 0]
    /\ UNCHANGED <<day,ledger,lost,refused>>
Request(c,p) ==
    LET q == Portion(p)
        allowed == /\ c="owner" \/ Fault="Stranger"
                   /\ p \in 1..100 /\ (q*95) \div 100 >= 1
        new == [n EXCEPT !.amount=q, !.due=q, !.free=@-q, !.claimant=c, !.status="Waiting"]
    IN /\ n.status="Idle" /\ day=0
       /\ n' = IC!Commit(n,new,TRUE,allowed)
       /\ refused' = (refused \/ ~allowed)
       /\ UNCHANGED <<day,ledger,lost>>
Bonus ==
    /\ n.status # "Idle" /\ n.bonus=0
    /\ n' = [n EXCEPT !.bonus=3, !.free=@+3]
    /\ UNCHANGED <<day,ledger,lost,refused>>
Tick ==
    /\ day<7 /\ n.status="Waiting" /\ day' = IF day=0 THEN 6 ELSE 7
    /\ UNCHANGED <<n,ledger,lost,refused>>
Submit ==
    /\ n.status="Waiting" /\ day >= (IF Fault="Early" THEN 6 ELSE 7)
    /\ n'=[n EXCEPT !.status="Sent",!.attempts=1]
    /\ UNCHANGED <<day,ledger,lost,refused>>
\* A failed service turn can defer an already reserved payout.
Decline ==
    /\ n.status="Waiting" /\ day=7
    /\ n'=[n EXCEPT !.deferred=TRUE]
    /\ UNCHANGED <<day,ledger,lost,refused>>
\* The ordinary SDK ICRCLedger transfer library excludes issuance.
\* Use an explicit fee-free mint peer. One retry uses the very same
\* request within the deduplication window. A late first mint may commit
\* either before or after the second request.
Mint(k) == [source |-> "issuer", recipient |-> n.claimant, amount |-> n.amount,
            created |-> 7, memo |-> k, fee |-> 0]
Apply(seq,tx) ==
    IF \E i \in DOMAIN seq : seq[i]=tx THEN seq ELSE Append(seq,tx)
Post(a) ==
    /\ n.status \in {"Sent","Unknown"} /\ a \in 1..n.attempts
    /\ ledger'=Apply(ledger,Mint(IF Fault="ChangeMemo" THEN a ELSE 1))
    /\ UNCHANGED <<n,day,lost,refused>>
Miss ==
    /\ n.status="Sent" /\ lost'=TRUE
    /\ n'=IF Fault="ReleaseUnknown" THEN
             [n EXCEPT !.status="Unknown",!.free=@+n.due,!.due=0]
           ELSE [n EXCEPT !.status="Unknown"]
    /\ UNCHANGED <<day,ledger,refused>>
Retry ==
    /\ n.status="Unknown" /\ n.attempts=1
    /\ n'=[n EXCEPT !.status="Sent",!.attempts=2]
    /\ UNCHANGED <<day,ledger,lost,refused>>
Account ==
    /\ n.status \in {"Sent","Unknown"}
    /\ LET exact == Len(ledger)=1 /\ ledger[1]=Mint(1)
           next == [n EXCEPT !.status="Paid", !.minted=n.due, !.due=0,
                     !.free=IF Fault="ResetFree" THEN 0 ELSE @]
       IN \E ok \in BOOLEAN : n'=IC!Commit(n,next,ok,exact \/ Fault="BlindReceipt")
    /\ UNCHANGED <<day,ledger,lost,refused>>

Next == (\E p \in {50,100} : Stake(p))
        \/ (\E c \in {"owner","other"}, p \in {0,1,50,100,101}: Request(c,p))
        \/ Dissolve \/ Tick \/ Bonus \/ Submit \/ Decline
        \/ (\E a \in {1,2}: Post(a)) \/ Miss \/ Retry \/ Account \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

MaturitySafe ==
    /\ n.claimant="owner"
    /\ n.free>=0 /\ n.staked>=0 /\ n.due>=0
    /\ n.free+n.staked+n.due+n.minted = 20+n.bonus
    /\ (n.dissolved => n.staked=0)
    /\ (n.attempts>0 => day>=7)
    /\ (n.status \in {"Waiting","Sent","Unknown"} => n.due=n.amount /\ n.due>1)
    /\ (n.status="Paid" => n.minted=n.amount /\ Len(ledger)=1)
    /\ Len(ledger)<=1
    /\ (Len(ledger)=1 => ledger[1]=Mint(1) /\ n.minted+n.due=n.amount)

NeverStaked == ~(n.staked=10 /\ n.free=10 /\ Len(ledger)=0)
NeverUnlocked == ~(n.moved /\ n.dissolved /\ n.free=20 /\ n.status="Idle")
NeverRefused == ~(refused /\ n.free=20 /\ n.status="Idle")
NeverWait == ~(day=6 /\ n.amount=10 /\ n.due=10 /\ n.free=10 /\ n.status="Waiting")
NeverHeld == ~(n.status="Unknown" /\ n.amount=20 /\ n.due=20 /\ Len(ledger)=1)
NeverRecovered == ~(lost /\ n.status="Paid" /\ n.attempts=2 /\ n.minted=20 /\ n.free=3)
NeverDeclined == ~(n.deferred /\ n.status="Paid" /\ n.free=0 /\ n.minted=20)
=============================================================================
