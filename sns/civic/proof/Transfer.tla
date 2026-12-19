------------------------------ MODULE Transfer ------------------------------
EXTENDS Integers, Sequences
IC == INSTANCE ICRules
L == INSTANCE ICRCLedger
H == INSTANCE ICRCHistory
CONSTANT RefreshAfterExpiry
VARIABLES now, ledger, calls, payout, evidence
vars == <<now, ledger, calls, payout, evidence>>

\* One approved payout. The canister reserves amount + fee and dispatches
\* atomically before this model starts. Memo 42 names this operation only.
\* A real earlier transfer differs solely by memo. Its receipt must not pay 42.
Source == L!Account("DAO", 7)
Recipient == L!Account("member", 8)
Policy == L!Policy(1, 1, 0, TRUE)
Original == L!Transfer(Source.sub, Recipient, 3, Policy.fee, 42, 0)
Expected == [caller |-> Source.owner, arg |-> Original]
Prior == [Expected EXCEPT !.arg.memo = 41]
Initial == [k \in {L!Key(Source), L!Key(Recipient)} |-> IF k = L!Key(Source) THEN 13 ELSE 0]
Open == [status |-> "Held", block |-> L!None]
Paid(id) == [status |-> "Confirmed", block |-> id]
Send(arg) == [arg |-> arg, phase |-> "Sent", answer |-> "None", block |-> L!None]
Expired == now > Original.created + Policy.maxAge

Init ==
    /\ now = 0 /\ calls = <<Send(Original)>> /\ payout = Open /\ evidence = "None"
    /\ ledger = L!Apply(L!Start(Initial), Policy, 0, Prior.caller, Prior.arg).state

Tick ==
    /\ now < 2 /\ now' = now + 1
    /\ UNCHANGED <<ledger, calls, payout, evidence>>

\* Timeout is not cancellation. A late request may still be processed in
\* send order even when the caller has already dispatched the exact retry.
Timeout(i) ==
    /\ calls[i].phase = "Sent"
    /\ calls' = [calls EXCEPT ![i].phase = "Unknown"]
    /\ UNCHANGED <<now, ledger, payout, evidence>>
Drop(i) ==
    /\ calls[i].phase = "Unknown"
    /\ calls' = [calls EXCEPT ![i].phase = "Dropped"]
    /\ UNCHANGED <<now, ledger, payout, evidence>>

Pending(i) == calls[i].phase \in {"Sent", "Unknown"}
Process(i, trap) ==
    /\ Pending(i) /\ \A j \in 1..(i-1) : ~Pending(j)
    /\ LET r == L!Apply(ledger, Policy, now, Source.owner, calls[i].arg)
       IN /\ ledger' = IC!Commit(ledger, r.state, ~trap, TRUE)
          /\ calls' = [calls EXCEPT ![i].phase = IF @ = "Sent" THEN "Reply"
                                                      ELSE IF i < Len(calls) THEN "AfterRetry"
                                                      ELSE "Late",
                                    ![i].answer = IF trap THEN "Reject" ELSE r.status,
                                    ![i].block = IF trap THEN L!None ELSE r.value]
    /\ UNCHANGED <<now, payout, evidence>>

\* Only IC callback context authenticates the pinned token ledger and request.
\* A first explicit TooOld excludes a debit for this operation. A later one
\* cannot establish what happened to the earlier call. A reject is ambiguous.
Retain(old) == old
Handle(i, mode) ==
    /\ calls[i].phase = "Reply"
    /\ LET r == calls[i]
           result == CASE payout # Open -> payout
                       [] r.answer \in {"Ok", "Duplicate"} -> Paid(r.block)
                       [] r.answer = "TooOld" /\ i = 1 -> [Open EXCEPT !.status = "Failed"]
                       [] OTHER -> Open
       IN payout' = IC!HandleResponse(payout, result, Retain, mode # "Lost",
                                      mode = "Handled", TRUE)
    /\ calls' = [calls EXCEPT ![i].phase = mode]
    /\ UNCHANGED <<now, ledger, evidence>>

Retry ==
    /\ payout = Open /\ Len(calls) = 1 /\ now > 0
    /\ calls[1].phase \in {"Unknown", "Dropped", "Late", "Lost", "Trapped", "Handled"}
    /\ ~Expired \/ RefreshAfterExpiry
    /\ LET arg == IF Expired THEN [Original EXCEPT !.created = now] ELSE Original
       IN calls' = Append(calls, Send(arg))
    /\ UNCHANGED <<now, ledger, payout, evidence>>

\* A trusted certificate verifier supplies authenticity, ledger principal
\* and freshness. Hash abstracts a collision-free, schema-checked block hash.
\* Read up to two blocks backwards to genesis. The reader can see a stale
\* prefix or a tampered block. Neither absence nor a mismatch frees funds.
Hash(b) == Append(b.phash, b.value)
Valid(b) == b.value.arg.op = "transfer"
First == H!Add(H!Start, Prior, Hash)
History(n) == IF n = 1 THEN First ELSE H!Add(First, ledger.history[2], Hash)
Recovered(n, mode) ==
    LET log == History(n)
        cert == [authentic |-> mode # "Forged", fresh |-> TRUE,
                 ledger |-> IF mode = "WrongLedger" THEN "other" ELSE "token",
                 last_block_index |-> n-1, last_block_hash |-> H!Tip(log, Hash).hash]
        fresh == H!Reader(H!Tip(H!Start, Hash))
        pinned == H!Pin(fresh, "token", cert)
        b == H!Blocks(log)[n]
        offered == IF mode = "Changed" THEN [b EXCEPT !.value.arg.memo = 42] ELSE b
        atTip == H!Present(pinned, n-1, offered, Hash, Valid)
        full == IF n = 1 THEN atTip ELSE H!Present(atTip, 0, H!Blocks(log)[1], Hash, Valid)
        verified == H!Finish(full).batch
    IN Len(verified) = n /\ verified[n].value = Expected

Inspect ==
    /\ Expired /\ payout = Open
    /\ \E n \in DOMAIN ledger.history, mode \in {"Honest", "WrongLedger", "Forged", "Changed"} :
        LET match == Recovered(n, mode)
        IN /\ payout' = IF match THEN Paid(n-1) ELSE payout
           /\ evidence' = IF match THEN "Verified" ELSE IF mode = "Honest" THEN "WrongMemo" ELSE mode
    /\ UNCHANGED <<now, ledger, calls>>

Next ==
    \/ \E i \in DOMAIN calls :
          \/ \E trap \in BOOLEAN : Process(i, trap)
          \/ \E mode \in {"Handled","Lost","Trapped"} : Handle(i, mode)
          \/ Timeout(i) \/ Drop(i)
    \/ Tick \/ Retry \/ Inspect
    \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

Debits == Len(ledger.history) - 1
TransferSafe ==
    /\ Debits \in 0..1 /\ ledger.history[1] = Prior
    /\ (Debits = 1 => ledger.history[2] = Expected)
    /\ ledger.balances[L!Key(Source)] = 9 - 4*Debits
    /\ ledger.balances[L!Key(Recipient)] = 3 + 3*Debits
    /\ (payout.status = "Confirmed" => Debits = 1 /\ payout.block = 1)
    /\ (payout.status = "Failed" => Debits = 0 /\ Len(calls) = 1 /\ calls[1].answer = "TooOld")
    /\ (payout.status = "Held" => payout = Open)

NeverDuplicate == ~(Len(calls) = 2 /\ calls[1].phase = "Trapped" /\
                     calls[2].answer = "Duplicate" /\ calls[2].phase = "Handled" /\ payout = Paid(1))
NeverLateDebit == ~(Len(calls) = 2 /\ calls[1].phase = "AfterRetry" /\ calls[1].answer = "Ok" /\
                     calls[2].answer = "Duplicate" /\ payout = Paid(1))
NeverUncertain == ~(Len(calls) = 2 /\ calls[1].phase = "Lost" /\ Debits = 1 /\
                     calls[2].answer = "TooOld" /\ calls[2].phase = "Handled" /\ payout = Open)
NeverConfirmed == ~(calls[1].phase = "Lost" /\ evidence = "Verified" /\ payout = Paid(1))
NeverMismatch == ~(evidence = "WrongMemo" /\ payout = Open /\ Debits = 0)
NeverRejected == ~(calls[1].answer = "Reject" /\ calls[1].phase = "Handled" /\ payout = Open)
NeverFailure == payout.status # "Failed"
=============================================================================
