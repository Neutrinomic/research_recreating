-------------------------- MODULE Withdrawal ---------------------------
EXTENDS Integers, Sequences
L == INSTANCE ICRCLedger
H == INSTANCE ICRCHistory
C == INSTANCE ICCall
IC == INSTANCE ICRules
I == INSTANCE ICInstall
M == INSTANCE ICManagement
CONSTANT Fault
VARIABLES row, ledger, lane, wire, reply, now, fee, upgraded, firstLoss, event
vars == <<row, ledger, lane, wire, reply, now, fee, upgraded, firstLoss, event>>

\* One external ICRC-1 asset. The exchange is the sole custody writer.
\* A prior unrelated transfer at index zero establishes a nonempty log.
Peer == "ledger-A"
Vault == L!Account("exchange", 42)
Payee == L!Account("recipient", 7)
Payer == L!Account("other", L!None)
First == [caller |-> "other", arg |-> L!Transfer(L!None, Payee, 1, 1, 3, 0)]
Balances == [k \in {L!Key(Vault), L!Key(Payee), L!Key(Payer)} |->
             IF k = L!Key(Vault) THEN 211 ELSE IF k = L!Key(Payer) THEN 2 ELSE 0]
Policy(f) == L!Policy(f, 1, 0, FALSE)
InitialLedger == L!Apply(L!Start(Balances), Policy(1), 0, First.caller, First.arg).state
Intent == [owner |-> "alice", id |-> 77, peer |-> Peer, caller |-> Vault.owner,
           arg |-> L!Transfer(42, Payee, 100, 1, 77, 0)]
Expected == [caller |-> "exchange", arg |-> [op |-> "transfer", sub |-> 42,
                to |-> [owner |-> "recipient", sub |-> 7], amount |-> 100,
                fee |-> 1, memo |-> 77, created |-> 0]]
Empty == [phase |-> "new", request |-> Intent, by |-> "", free |-> 110, other |-> 101,
          principal |-> 0, feeLock |-> 0, attempts |-> 0, index |-> L!None,
          proof |-> "", answer |-> ""]
NoReply == [status |-> "none", value |-> L!None]
Init ==
    /\ row = Empty /\ ledger = InitialLedger /\ lane = C!Initial
    /\ wire = Intent /\ reply = NoReply /\ now = 0 /\ fee = 1
    /\ upgraded = FALSE /\ firstLoss = "" /\ event = "start"

Holding == row.phase = "held"
Uncertain == Holding /\ row.attempts > 0 /\ C!Ready(lane)
Paid == row.phase = "paid"
Refunded == row.phase = "returned"
Committed == Len(ledger.history) = 2
Custody == ledger.balances[L!Key(Vault)]
Received == ledger.balances[L!Key(Payee)] - 1
Resolve(r, outcome, idx, reason) ==
    [r EXCEPT !.phase = outcome, !.principal = 0, !.feeLock = 0, !.index = idx,
              !.proof = reason,
              !.free = IF outcome = "returned" THEN @ + r.principal + r.feeLock ELSE @]

\* Authenticate before returning an existing owner's receipt. One key and
\* one authorized payload. A later request may try another subaccount.
Request(who, arg) ==
    LET authorized == who = Intent.owner \/ Fault = "caller"
        fresh == row.phase = "new"
        cap == IF Fault = "fee" THEN 0 ELSE arg.fee
        ok == authorized /\ fresh /\ row.free >= arg.amount + cap
    IN /\ fresh => arg = Intent.arg
       /\ row' = IF ok THEN [row EXCEPT !.by = who, !.phase = "held",
                    !.request.arg = arg, !.free = @ - arg.amount - cap,
                    !.principal = arg.amount, !.feeLock = cap] ELSE row
       /\ event' = CASE ~authorized -> "foreign"
                     [] ok -> "reserved"
                     [] arg # row.request.arg -> "conflict"
                     [] OTHER -> "existing"
       /\ UNCHANGED <<ledger, lane, wire, reply, now, fee, upgraded, firstLoss>>

\* At most one other wallet movement. Bob's credit is internal, and
\* even a later refund must leave that completed movement intact.
MoveFree ==
    /\ Uncertain /\ row.other = 101
    /\ \E amount \in {9, 10} :
         IF amount > row.free THEN /\ row' = row /\ event' = "short"
         ELSE /\ row' = [row EXCEPT !.free = @ - amount, !.other = @ + amount]
              /\ event' = "moved"
    /\ UNCHANGED <<ledger, lane, wire, reply, now, fee, upgraded, firstLoss>>
Tick ==
    /\ Holding /\ now < 2 /\ now' = now + 1
    /\ UNCHANGED <<row, ledger, lane, wire, reply, fee, upgraded, firstLoss, event>>
RaiseFee ==
    /\ Holding /\ fee = 1 /\ fee' = 2
    /\ UNCHANGED <<row, ledger, lane, wire, reply, now, upgraded, firstLoss, event>>

\* The second send must use the exact argument and caller within the
\* permitted send interval. An in-time call can reach the ledger too late.
Send ==
    /\ Holding /\ C!Ready(lane) /\ row.attempts < 2
    /\ now <= 1 \/ (row.attempts = 1 /\ Fault = "expired")
    /\ lane' = C!Perform(lane, TRUE)
    /\ wire' = IF upgraded /\ Fault = "rebuild"
               THEN [row.request EXCEPT !.arg.memo = 78] ELSE row.request
    /\ row' = [row EXCEPT !.attempts = @ + 1]
    /\ event' = IF now > 1 THEN "unsafeSend" ELSE "sent"
    /\ UNCHANGED <<ledger, reply, now, fee, upgraded, firstLoss>>
Process ==
    /\ lane.phase = "sent"
    /\ LET r == L!Apply(ledger, Policy(fee), now, wire.caller, wire.arg)
       IN /\ ledger' = r.state /\ reply' = [status |-> r.status, value |-> r.value]
    /\ lane' = C!Received(lane) /\ event' = "processed"
    /\ UNCHANGED <<row, wire, now, fee, upgraded, firstLoss>>
Late ==
    /\ lane.late
    /\ ledger' = L!Apply(ledger, Policy(fee), now, wire.caller, wire.arg).state
    /\ lane' = C!LateArrival(lane) /\ event' = "late"
    /\ UNCHANGED <<row, wire, reply, now, fee, upgraded, firstLoss>>
Lost ==
    /\ C!Live(lane)
    /\ lane' = C!Unknown(lane, lane.phase = "sent") /\ reply' = NoReply
    \* firstLoss is a trace monitor, invisible to the exchange.
    /\ LET label == IF reply.status = "Ok" THEN "lostSuccess" ELSE "unknown"
       IN /\ firstLoss' = IF row.attempts = 1 THEN label ELSE firstLoss
          /\ event' = label
    /\ UNCHANGED <<row, wire, ledger, now, fee, upgraded>>

\* The SDK peer's authenticated success and duplicate point to the same
\* exact transaction. A definitive first refusal covers just one call.
\* A refusal on retry says nothing about an earlier unknown result.
Complete ==
    LET status == reply.status
        observed == [row EXCEPT !.answer = status]
    IN IF status \in {"Ok", "Duplicate"}
       THEN Resolve(observed, "paid", reply.value, status)
       ELSE IF row.attempts = 1 \/ Fault = "retryRefusal"
       THEN Resolve(observed, "returned", L!None, "definitive")
       ELSE observed
Callback ==
    /\ lane.phase = "received"
    /\ \E trap \in BOOLEAN :
        /\ row' = IC!Commit(row, Complete, ~trap, TRUE)
        /\ firstLoss' = IF trap /\ row.attempts = 1 THEN "trap" ELSE firstLoss
        /\ lane' = IF trap THEN C!Trapped(lane, TRUE) ELSE C!Returned(lane)
        /\ event' = IF trap THEN "trap" ELSE reply.status
    /\ reply' = NoReply /\ UNCHANGED <<ledger, wire, now, fee, upgraded>>

\* One authorized upgrade after an unknown first attempt. Only the
\* stable image retains the row. The old call may still arrive remotely.
Target == M!Target("exchange", "subnet", M!Policy({"controller"}, {}, {}, FALSE), 0)
Code(id) == I!Code(id, "private", 1, 1, Empty, 0)
Fits(image) == TRUE
Post(image) == I!Hook([image EXCEPT !.heap = image.stable], TRUE)
Upgrade ==
    /\ Uncertain /\ row.attempts = 1 /\ ~upgraded
    /\ LET old == [I!Empty("exchange", Empty) EXCEPT !.installed = TRUE,
                       !.code = Code("v1"), !.stable = row, !.pages = 1]
           r == I!Apply(old, Target, "controller", I!Request("upgrade","replace",FALSE),
                        Code("v2"), "Replica", I!Pass, I!Pass, I!Pass, Post, Fits)
       IN /\ r.outcome = "ok" /\ row' = r.image.heap
          /\ event' = IF row' = row THEN "upgraded" ELSE "lostRow"
    /\ upgraded' = TRUE /\ UNCHANGED firstLoss
    /\ UNCHANGED <<ledger, lane, wire, reply, now, fee>>

\* Read a contiguous suffix and the archived genesis from a certified
\* tip. The verdict and the ledger's execution-time fence are assumptions.
Digest(block) == Append(block.phash, block.value)
Valid(block) == block.value \in {First, Expected}
History(verdict) ==
    LET first == H!Archive(H!Add(H!Start, First, Digest), 1)
        log == IF Committed /\ verdict \notin {"stale","earlier"}
               THEN H!Add(first, ledger.history[2], Digest) ELSE first
        cert == [authentic |-> TRUE, ledger |-> IF verdict = "foreign" THEN "ledger-B" ELSE Peer,
                 fresh |-> verdict # "stale" \/ Fault = "stale",
                 last_block_index |-> H!Size(log)-1, last_block_hash |-> H!Tip(log, Digest).hash]
        tip == H!Pin(H!Reader(H!Tip(H!Start, Digest)), row.request.peer, cert)
        suffix == IF H!Size(log) = 2 THEN H!Present(tip, 1, log.local[1], Digest, Valid)
                  ELSE tip
    IN H!Finish(H!Present(suffix, 0, log.archive[1], Digest, Valid)).batch
Reconcile ==
    /\ Uncertain
    /\ \E verdict \in {"verified", "stale", "foreign", "earlier"} :
        LET batch == History(verdict)
            \* A valid tip may still predate the final acceptance boundary.
            coveredThrough == IF verdict = "earlier" THEN 0 ELSE now
            settled == Len(batch) = 2 /\ batch[2].value = Expected
            empty == Len(batch) = 1 /\ (coveredThrough > 1 \/ Fault = "early")
        IN /\ row' = IF settled THEN Resolve(row, "paid", 1, "history")
                     ELSE IF empty THEN Resolve(row, "returned", L!None, "absent")
                     ELSE row
           /\ event' = IF verdict # "verified" /\ row' # row THEN "invalidProof"
                       ELSE IF Len(batch) = 0 THEN "untrusted"
                       ELSE IF verdict = "earlier" THEN "beforeFence"
                       ELSE IF settled THEN "found" ELSE IF empty THEN "absent" ELSE "waiting"
    /\ UNCHANGED <<ledger, lane, wire, reply, now, fee, upgraded, firstLoss>>

\* A reservation that was durably never sent can expire locally.
ExpireUnsent ==
    /\ Holding /\ row.attempts = 0 /\ now = 2
    /\ row' = Resolve(row, "returned", L!None, "unsent")
    /\ event' = "unsent"
    /\ UNCHANGED <<ledger, lane, wire, reply, now, fee, upgraded, firstLoss>>

Next == ExpireUnsent \/ Send \/ Process \/ Late \/ Lost \/ Callback \/ Tick \/ RaiseFee \/ Upgrade
        \/ MoveFree \/ Reconcile
        \/ \E who \in {"alice", "bob"}, a \in {Intent.arg, [Intent.arg EXCEPT !.to.sub = 8]} :
               Request(who, a)
Spec == Init /\ [][Next]_vars

\* A posted but locally unresolved transfer consumes custody already.
\* Subtract its locked amount from gross claims until the receipt lands.
WithdrawalSafety ==
    /\ event \notin {"unsafeSend", "invalidProof", "lostRow"}
    /\ row.phase \in {"new", "held", "paid", "returned"}
    /\ row.attempts \in 0..2 /\ row.other \in {101,110} /\ row.free >= 0
    /\ row.request.owner = "alice" /\ row.request.id = 77 /\ row.request.peer = "ledger-A"
    /\ [caller |-> row.request.caller, arg |-> row.request.arg] = Expected
    /\ wire = row.request /\ (row.phase = "new" => row = Empty)
    /\ row.phase # "new" => row.by = "alice"
    /\ <<row.principal, row.feeLock>> = IF Holding THEN <<100, 1>> ELSE <<0, 0>>
    /\ row.free + row.other = (IF Paid \/ Holding THEN 110 ELSE 211)
    /\ Len(ledger.history) \in {1,2} /\ ledger.history[1] = First
    /\ Custody = (IF Committed THEN 110 ELSE 211)
    /\ Received = (IF Committed THEN 100 ELSE 0)
    /\ Custody + Received + (IF Committed THEN 1 ELSE 0) = 211
    /\ Custody + (IF Committed /\ Holding THEN 101 ELSE 0)
       = row.free + row.other + row.principal + row.feeLock
    /\ Committed => ledger.history[2] = Expected /\ ~Refunded
    /\ Paid => Committed /\ row.index = 1 /\ row.proof \in {"Ok","Duplicate","history"}
    /\ ~Paid => row.index = L!None
    /\ Refunded => ~Committed /\
         ((row.proof = "definitive" /\ row.attempts = 1 /\ ~lane.late
                                      /\ row.answer \in {"BadFee", "TooOld"})
          \/ (row.proof = "absent" /\ row.attempts > 0 /\ now = 2)
          \/ (row.proof = "unsent" /\ row.attempts = 0 /\ now = 2))
    /\ C!Live(lane) => Holding
    /\ row.attempts = 2 => firstLoss # ""

NeverForeign == ~(event = "foreign" /\ row = Empty)
NeverConflict == ~(event = "conflict" /\ Holding /\ row.attempts = 1)
NeverPaidReplay == ~(event = "existing" /\ Paid /\ row.proof = "Ok")
NeverDuplicate == ~(Paid /\ firstLoss = "lostSuccess" /\ row.proof = "Duplicate")
NeverUpgrade == ~(upgraded /\ Paid /\ firstLoss = "lostSuccess" /\ row.proof = "Duplicate")
NeverFeeChange == ~(Uncertain /\ Committed /\ firstLoss = "lostSuccess" /\ row.answer = "BadFee")
NeverOldRetry == ~(Uncertain /\ Committed /\ firstLoss = "lostSuccess" /\ row.answer = "TooOld")
NeverAfterWindow == ~(Paid /\ row.proof = "history" /\ row.answer = "TooOld")
NeverFirstRefusal == ~(Refunded /\ row.answer = "BadFee" /\ row.attempts = 1)
NeverWait == ~(event = "waiting" /\ lane.late /\ ~Committed)
NeverFinalAbsence == ~(Refunded /\ row.proof = "absent" /\ event = "late" /\ row.other = 110)
NeverBeforeFence == ~(event = "beforeFence" /\ Uncertain /\ Committed /\ now = 2)
NeverUnsent == ~(Refunded /\ row.proof = "unsent" /\ row.free = 110)
NeverStale == ~(event = "untrusted" /\ Uncertain /\ Committed /\ now = 2)
NeverShort == ~(Uncertain /\ event = "short" /\ row.free = 9)
NeverTrap == ~(Paid /\ firstLoss = "trap" /\ row.proof = "history")
========================================================================
