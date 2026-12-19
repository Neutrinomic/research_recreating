-------------------------- MODULE ExitRecovery ---------------------------
EXTENDS Integers, Sequences
IC == INSTANCE ICRules
Call == INSTANCE ICCall
Takt == INSTANCE TaktRemote
L == INSTANCE ICRCLedger
H == INSTANCE ICRCHistory
CONSTANT Fault
VARIABLES kind, now, ledger, lane, app, scan, grew, event
vars == <<kind, now, ledger, lane, app, scan, grew, event>>

\* Local exchange time classes: creation, creation + 24h5m, one ns later.
\* The ledger can accept throughout the model. Only a later replicated
\* read from the same sender to the same ledger fences older executions.
Player == L!Account("alice",L!None)
Vault == L!Account("exchange",L!None)
Sink == L!Account("recipient",L!None)
Extra == L!Account("bob",L!None)
Policy == L!Policy(1,1,0,FALSE)
Pull == kind = "pull"
Tx == [caller |-> Vault.owner, arg |->
       IF Pull THEN L!TransferFrom(L!None,Player,Vault,100,1,7,1)
       ELSE L!Transfer(L!None,Sink,100,1,7,1)]
Apply(s) == L!Apply(s,Policy,1,Tx.caller,Tx.arg)
Balances == [k \in {L!Key(Player),L!Key(Vault),L!Key(Sink),L!Key(Extra)} |->
             CASE k = L!Key(Player) -> 102
               [] k = L!Key(Vault) -> IF Pull THEN 9 ELSE 110
               [] k = L!Key(Extra) -> 4
               [] OTHER -> 0]
Approve == L!Apply(L!Start(Balances),Policy,1,Player.owner,
                   L!Approve(L!None,Vault,101,0,4,1,10,1)).state
Other(s,id) == L!Apply(s,Policy,1,Extra.owner,L!Transfer(L!None,Sink,1,1,id,1)).state
Initial == L!Apply(Approve,Policy,1,Extra.owner,L!Transfer(L!None,Sink,1,1,2,1)).state
Unknown == Takt!Reply(Takt!Calling,FALSE,FALSE)
EmptyScan == [tip |-> 0, cursor |-> 0, seen |-> <<>>, closed |-> FALSE]
Pending == app.status = 3 /\ ~app.queued
HasBlock == Len(ledger.history) >= 3 /\ ledger.history[3] = Tx
Init ==
    /\ kind \in {"pull","payout"} /\ now = 1 /\ ledger = Initial
    /\ lane = Call!Unknown(Call!Perform(Call!Initial,TRUE),TRUE)
    /\ app = [status |-> 3, free |-> 9, locked |-> IF Pull THEN 0 ELSE 101,
              tries |-> 1, queued |-> FALSE, task |-> Unknown, posts |-> 0,
              returns |-> 0, index |-> L!None]
    /\ scan = EmptyScan /\ grew = FALSE /\ event = "unknown"
Tick ==
    /\ now < 3 /\ now' = now+1
    /\ UNCHANGED <<kind,ledger,lane,app,scan,grew,event>>
Late ==
    /\ lane.late
    \* In the unordered control delay the surviving send until after
    \* the false absence decision, so the trace shows the actual loss.
    /\ Fault # "noFence" \/ scan.tip = 0 \/ app.status = 7
    /\ ledger' = Apply(ledger).state /\ lane' = Call!LateArrival(lane)
    /\ event' = IF Apply(ledger).status = "Duplicate" THEN "duplicate"
                ELSE IF now = 3 THEN "afterCutoff" ELSE "arrived"
    /\ UNCHANGED <<kind,now,app,scan,grew>>

\* One explicit resend, followed by another unknown outcome. A queued
\* confirmation must exclude a send even if its local post has not run.
Retry ==
    /\ now = 1 /\ app.tries = 1 /\ app.status = 3
    /\ LET allow == ~app.queued \/ Fault = "retry"
           dispatched == IC!Dispatched(allow,0,TRUE,TRUE)
       IN /\ lane' = IF dispatched THEN Call!Unknown(Call!Perform(lane,TRUE),TRUE) ELSE lane
          /\ app' = IF dispatched THEN [app EXCEPT !.tries = 2] ELSE app
          /\ event' = IF app.queued THEN IF dispatched THEN "bad" ELSE "retryDenied" ELSE "retry"
    /\ UNCHANGED <<kind,now,ledger,scan,grew>>

\* The authenticated ledger can prove a known block before the cutoff.
\* Resolve the remote uncertainty first, then post locally in another turn.
Queue(i) == [app EXCEPT !.queued = TRUE, !.index = i, !.task = Takt!Resolve(@)]
KnownBlock ==
    /\ Pending /\ HasBlock
    /\ app' = Queue(2) /\ event' = "known"
    /\ UNCHANGED <<kind,now,ledger,lane,scan,grew>>
Post ==
    /\ app.queued \/ (app.status = 4 /\ Fault = "double")
    /\ \E trap \in BOOLEAN :
        LET next == [app EXCEPT !.status = 4, !.queued = FALSE, !.posts = @+1,
                     !.locked = 0, !.free = IF Pull THEN @+100 ELSE @]
        IN /\ app' = IC!Commit(app,next,~trap,TRUE)
           /\ event' = IF trap THEN "trap" ELSE "posted"
    /\ UNCHANGED <<kind,now,ledger,lane,scan,grew>>

\* The read executes in the ledger's first message, after all payment
\* sends. Older calls either ran (Late) or were dropped (Call!Received).
\* The fault reads from an unordered source while a prior send is live.
Begin ==
    /\ Pending /\ scan.tip = 0
    /\ LET ok == now > 2 \/ (now = 2 /\ Fault = "early")
           fence == Call!Returned(Call!Received(Call!Perform(lane,TRUE)))
       IN /\ lane' = IF ok /\ Fault # "noFence" THEN fence ELSE lane
          /\ scan' = IF ok THEN [scan EXCEPT !.tip = Len(ledger.history), !.closed = now > 2] ELSE scan
          /\ event' = IF ok THEN "pinned" ELSE IF now = 2 THEN "premature" ELSE "early"
    /\ UNCHANGED <<kind,now,ledger,app,grew>>
OpenGrowth == Pending /\ scan.cursor = 1 /\ scan.cursor < scan.tip
AppendOther ==
    /\ OpenGrowth /\ ~grew /\ ~lane.late
    /\ ledger' = Other(ledger,3) /\ grew' = TRUE
    /\ UNCHANGED <<kind,now,lane,app,scan,event>>
Digest(b) == Append(b.phash,b.value)
Chain ==
    LET a == H!Add(H!Start,ledger.history[1],Digest)
        b == H!Archive(H!Add(a,ledger.history[2],Digest),2)
        c == IF Len(ledger.history) > 2 THEN H!Add(b,ledger.history[3],Digest) ELSE b
    IN IF Len(ledger.history) = 4 THEN H!Add(c,ledger.history[4],Digest) ELSE c
OpenPage == Pending /\ scan.cursor < scan.tip
Release == [app EXCEPT !.status = 7, !.free = @ + app.locked, !.locked = 0, !.returns = @+1,
                !.task = Takt!Resolve(@)]

\* One authenticated block per successful invocation. Never skip a hole
\* or treat an archive failure as an empty block. The independent seen
\* sequence records actual observations, not the proposed cursor.
Read ==
    /\ OpenPage
    /\ \E outcome \in {"ok","gap","archiveError","wrongPeer"} :
        LET i == scan.cursor
            source == H!Route(Chain,i)
            archived == source = "archive"
            block == IF archived THEN Chain.archive[i+1] ELSE Chain.local[i-1]
            valid == outcome = "ok" /\ source # "missing"
            skip == (Fault = "gap" /\ outcome = "gap")
                    \/ (Fault = "archive" /\ outcome = "archiveError")
            advance == valid \/ skip
            match == valid /\ block.value = Tx
            finish == advance /\ i+1 = scan.tip
        IN /\ outcome = "archiveError" => archived
           /\ scan' = [scan EXCEPT !.cursor = IF advance THEN i+1 ELSE i,
                         !.seen = IF valid THEN Append(@,block.value) ELSE @]
           /\ app' = IF match THEN Queue(i) ELSE IF finish THEN Release ELSE app
           /\ event' = CASE ~valid /\ app' # app -> "bad"
                         [] ~valid -> outcome
                         [] match -> "found"
                         [] finish -> "absent"
                         [] OTHER -> "progress"
    /\ UNCHANGED <<kind,now,ledger,lane,grew>>

\* A late attempt result or scan response cannot overrule a queued
\* or terminal decision. Include the observed block and repeated absence.
Stale ==
    /\ app.queued \/ app.status \in {4,7}
    /\ app' = IF Fault = "repeat" /\ app.status = 7 THEN Release ELSE app
    /\ event' = IF app' # app THEN "bad" ELSE "stale"
    /\ UNCHANGED <<kind,now,ledger,lane,scan,grew>>
Next == Tick \/ Late \/ Retry \/ KnownBlock \/ Post \/ Begin \/ AppendOther \/ Read \/ Stale
Spec == Init /\ [][Next]_vars

ExitRecoverySafety ==
    /\ event # "bad" /\ app.tries \in {1,2}
    /\ scan.cursor \in 0..scan.tip /\ scan.tip <= Len(ledger.history)
    /\ scan.tip > 0 => scan.closed /\ now = 3
    /\ Len(scan.seen) = scan.cursor
    /\ scan.seen = SubSeq(ledger.history,1,scan.cursor)
    /\ app.returns = (IF app.status = 7 THEN 1 ELSE 0)
    /\ app.posts = (IF app.status = 4 THEN 1 ELSE 0)
    /\ app.status \in {3,4,7}
    /\ app.queued => app.status = 3
    /\ (app.task.phase = "done") = (app.queued \/ app.status \in {4,7})
    /\ (app.queued \/ app.status = 4) => HasBlock /\ app.index = 2
    /\ app.status = 7 => ~HasBlock /\ scan.closed /\ scan.tip >= 2 /\ scan.cursor = scan.tip
    /\ app.locked = (IF ~Pull /\ app.status = 3 THEN 101 ELSE 0)
    /\ app.free = (IF Pull THEN IF app.status = 4 THEN 109 ELSE 9
                   ELSE IF app.status = 7 THEN 110 ELSE 9)
    /\ ledger.balances[L!Key(Vault)] = IF Pull THEN IF HasBlock THEN 109 ELSE 9
                                        ELSE IF HasBlock THEN 9 ELSE 110
    /\ ledger.balances[L!Key(Player)] = (IF Pull /\ HasBlock THEN 0 ELSE 101)

NeverPremature == ~(event = "premature" /\ now = 2 /\ scan = EmptyScan)
NeverArchive == ~(event = "archiveError" /\ scan.cursor = 1 /\ app.locked = 101)
NeverGap == ~(event = "gap" /\ scan.cursor = 1 /\ app.locked = 101)
NeverPartial == ~(event = "progress" /\ scan.cursor = 2 /\ scan.tip = 3 /\ app.locked = 101)
NeverPayout == ~(~Pull /\ app.status = 4 /\ scan.cursor = 3 /\ event = "posted")
NeverPull == ~(Pull /\ app.status = 4 /\ scan.cursor = 3 /\ event = "posted")
NeverReturn == ~(app.status = 7 /\ ~Pull /\ app.free = 110 /\ grew /\ event = "stale")
NeverNoCredit == ~(app.status = 7 /\ Pull /\ app.free = 9)
NeverLate == ~(event = "afterCutoff" /\ now = 3 /\ HasBlock /\ scan.tip = 0)
NeverDuplicate == ~(app.status = 4 /\ app.tries = 2 /\ event = "duplicate")
NeverWrongPeer == ~(event = "wrongPeer" /\ scan.cursor = 1 /\ app.locked = 101)
NeverQueued == ~(app.queued /\ event = "retryDenied" /\ now = 1)
NeverTrap == ~(app.queued /\ event = "trap" /\ app.locked = 101)
NeverStale == ~(app.queued /\ scan.cursor = 1 /\ event = "stale")
=========================================================================
