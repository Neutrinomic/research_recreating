------------------------------ MODULE Deposit ------------------------------
EXTENDS Integers, Sequences
L == INSTANCE ICRCLedger
H == INSTANCE ICRCHistory
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES active, books, peer, upgraded, event, intact
vars == <<active, books, peer, upgraded, event, intact>>

\* Two successive allowlisted ledgers for one asset. One closed historical
\* ledger never becomes the current ledger just because its symbol matches.
Ledgers == {"L1", "L2"}
Config(l) == [ledger |-> l, version |-> IF l = "L1" THEN 1 ELSE 2,
              asset |-> "asset", scale |-> 8, fee |-> 1, mode |-> "custody"]
Net(l) == IF l = "L1" THEN 100 ELSE 200
Payer == L!Account("alice", 3)
Other == L!Account("eve", 3)
Assigned == L!Account("custodian", 17)
Unknown == L!Account("custodian", 18)
Vault == L!Account("custodian", L!None)
Intent(l) == [config |-> Config(l), user |-> "alice", source |-> Payer,
              target |-> Assigned, amount |-> Net(l)+1, memo |-> 41]
Policy == L!Policy(1, 10, 0, FALSE)

\* Build an authentic history in the SDK ledger. Rows 0 and 1 are archived.
\* Only block 1 qualifies. Wrong payer, unassigned address, short amount,
\* repeated funding and wrong memo all represent real funds in custody.
Payment(who, to, qty, time) ==
    [caller |-> who.owner, arg |-> L!Transfer(who.sub, to, qty, 1, 41, time)]
Inbound(l) ==
    LET q == Net(l)+1
    IN <<Payment(Other, Assigned, q, 1),
         Payment(Payer, Assigned, q, 2),
         Payment(Payer, Unknown, q, 3),
         Payment(Payer, Assigned, 9, 4),
         Payment(Payer, Assigned, q, 5),
         [Payment(Payer, Assigned, q, 6) EXCEPT !.arg.memo = 42]>>
Initial == L!Start([k \in {L!Key(Payer), L!Key(Other), L!Key(Assigned),
                            L!Key(Unknown), L!Key(Vault)} |->
                      IF k \in {L!Key(Payer), L!Key(Other)} THEN 1000 ELSE 0])
Apply(s, tx) == L!Apply(s, Policy, 7, tx.caller, tx.arg)
AtCut(l) ==
    LET r == Inbound(l)
        a == Apply(Initial, r[1]).state
        b == Apply(a, r[2]).state
        c == Apply(b, r[3]).state
        d == Apply(c, r[4]).state
        e == Apply(d, r[5]).state
    IN Apply(e, r[6]).state
Digest(b) == Append(b.phash, b.value)
Schema(b) == b.value.arg.op = "transfer" /\ b.value.arg.amount > 0
Peers == [l \in Ledgers |-> AtCut(l)]
Log(l) ==
    LET h == Peers[l].history
        a == H!Add(H!Start, h[1], Digest)
        b == H!Add(a, h[2], Digest)
        c == H!Add(b, h[3], Digest)
        d == H!Add(c, h[4], Digest)
        e == H!Add(d, h[5], Digest)
    IN H!Archive(H!Add(e, h[6], Digest), 2)
Logs == [l \in Ledgers |-> Log(l)]
Tips == [l \in Ledgers |-> H!Tip(Logs[l], Digest)]
Read(log, prior, i, verdict) ==
    LET b == IF H!Route(log, i) = "archive" THEN log.archive[i+1]
             ELSE log.local[i+1-Len(log.archive)]
        given == IF i = 1 /\ verdict = "splice"
                 THEN [b EXCEPT !.value.arg.amount = @ + 1] ELSE b
        index == IF i = 1 /\ verdict = "index" THEN 0 ELSE i
    IN IF i = 2 /\ verdict = "gap" THEN prior
       ELSE H!Present(prior, index, given, Digest, Schema)
Batch(l, verdict) ==
    LET log == Logs[l]
        cert == [ledger |-> IF verdict = "source" THEN "unlisted" ELSE l,
                 authentic |-> verdict # "untrusted", fresh |-> verdict # "stale",
                 last_block_index |-> 5, last_block_hash |-> Tips[l].hash]
        initial == H!Reader(H!Tip(H!Start, Digest))
        pin == H!Pin(initial, l, cert)
        leaf == Read(log, Read(log, pin, 5, verdict), 4, verdict)
        mid == Read(log, leaf, 3, verdict)
        tail == Read(log, mid, 2, verdict)
        head == Read(log, Read(log, tail, 1, verdict), 0, verdict)
    IN H!Finish(head)
Verdicts == {"good","asset","config","mode","source","stale","untrusted","index","gap","splice"}
Proofs == [l \in Ledgers, v \in Verdicts |-> Batch(l, v)]

\* Every verified transfer has exactly one local disposition, even if an
\* authenticated inbound payment does not match a known open intent.
Empty == [rows |-> <<>>, checkpoint |-> H!Tip(H!Start, Digest), state |-> "empty",
          receipts |-> <<>>, alice |-> 0, eve |-> 0]
Here == books[active]
Matches(l, tx) ==
    LET intent == Intent(l)
        src == L!Account(tx.caller, tx.arg.sub)
    IN /\ (src = intent.source \/ Fault = "payer")
       /\ (tx.arg.to = intent.target \/ Fault = "target")
       /\ (tx.arg.amount = intent.amount \/ Fault = "amount")
       /\ (tx.arg.memo = intent.memo \/ Fault = "memo")
Classify(l, batch, i) ==
    IF ~Matches(l, batch[i].value) THEN "quarantine"
    ELSE IF Fault # "reuse" /\ (\E j \in 1..(i-1) : Matches(l, batch[j].value))
         THEN "repeat" ELSE "matched"

Request(l, verdict) ==
    CASE verdict = "asset" -> [Config(l) EXCEPT !.asset = "other"]
      [] verdict = "config" -> [Config(l) EXCEPT !.version = 0]
      [] verdict = "mode" -> [Config(l) EXCEPT !.mode = "ranked"]
      [] OTHER -> Config(l)
Plan(l, verdict) ==
    LET proof == Proofs[l, IF (Fault = "blind" /\ verdict = "untrusted") \/
                             (Fault = "walk" /\ verdict = "splice")
                          THEN "good" ELSE verdict]
        wanted == Request(l, verdict)
    IN IF /\ Here.state = "empty"
          /\ (wanted = Intent(active).config
              \/ (Fault = "old" /\ l # active)
              \/ (Fault = "scope" /\ verdict \in {"asset","config","mode"}))
          /\ Len(proof.batch) = 6
       THEN [Here EXCEPT !.rows = [i \in 1..6 |-> Classify(l, proof.batch, i)],
                        !.checkpoint = proof.checkpoint, !.state = "ready"]
       ELSE Here

Init ==
    /\ active = "L1" /\ upgraded = FALSE /\ event = "begin" /\ intact = TRUE
    /\ books = [l \in Ledgers |-> Empty]
    /\ peer = Peers

\* Pin a complete contiguous range, then persist its checkpoint and all
\* dispositions together. A stale delivery can race an allowlist change.
Index(l, verdict, trap) ==
    /\ Here.state = "empty"
    /\ LET planned == Plan(l, verdict)
           after == IC!Commit(Here, planned, ~trap, TRUE)
           expected == l = active /\ verdict = "good" /\ ~trap
       IN /\ books' = [books EXCEPT ![active] = after]
          /\ intact' = IF expected THEN after.state = "ready" ELSE after = Here
          /\ event' = IF trap THEN "rollback" ELSE IF l # active THEN "old" ELSE verdict
    /\ UNCHANGED <<active, peer, upgraded>>
IndexCurrent ==
    /\ Here.state = "empty"
    /\ \E v \in Verdicts :
          Index(active, v, FALSE)
IndexEarlier == active = "L2" /\ Index("L1", "good", FALSE)
TrapIndex == Here.state = "empty" /\ Index(active, "good", TRUE)

\* The authenticated sender executes one dated sweep, burning one atom.
\* A missing callback leaves a possible committed transfer and zero credit.
SweepTx(l) == Payment(Assigned, Vault, Net(l), 7)
Sweep ==
    /\ Here.state = "ready"
    /\ LET r == Apply(peer[active], SweepTx(active))
       IN /\ r.status = "Ok"
          /\ peer' = [peer EXCEPT ![active] = r.state]
    /\ \E returned \in BOOLEAN :
          /\ books' = [books EXCEPT ![active].state =
                        IF returned THEN "swept" ELSE "uncertain"]
          /\ event' = IF returned THEN "ack" ELSE "lost"
    /\ UNCHANGED <<active, upgraded, intact>>
RetrySweep ==
    /\ Here.state = "uncertain"
    /\ LET r == Apply(peer[active], SweepTx(active))
       IN /\ r.status = "Duplicate" /\ r.value = 6
          /\ r.state.history[r.value+1] = SweepTx(active)
          /\ peer' = [peer EXCEPT ![active] = r.state]
    /\ books' = [books EXCEPT ![active].state = "swept"]
    /\ event' = "recovered"
    /\ UNCHANGED <<active, upgraded, intact>>

\* Client keys can change. Membership is by ledger principal and absolute
\* block index, independent of claimant, version, memo or command key.
Post(origin, who, index, key, trap) ==
    /\ Here.state # "empty"
    /\ LET prior == {i \in DOMAIN Here.receipts :
               /\ Here.receipts[i].ledger = active /\ Here.receipts[i].block = index
               /\ (Fault # "userKey" \/ Here.receipts[i].client = key)}
           ready == Here.state = "swept" \/ (Fault = "early" /\ Here.state = "uncertain")
           allowed == /\ ready /\ Here.rows[index+1] = "matched"
                      /\ (origin = active \/ Fault = "staleClaim")
                      /\ (who = Intent(active).user \/ Fault = "owner") /\ prior = {}
           amount == Net(active) + (IF Fault = "fee" THEN 1 ELSE 0)
           ticket == [ledger |-> active, block |-> index, user |-> who,
                      amount |-> amount, client |-> key, config |-> Config(active)]
           candidate == IF allowed THEN [Here EXCEPT !.receipts = Append(@, ticket),
                                             ![who] = @ + amount] ELSE Here
           after == IC!Commit(Here, candidate, ~trap, TRUE)
           permitted == origin = active /\ Here.state = "swept" /\ Here.receipts = <<>> /\
                        who = "alice" /\ index = 1 /\ ~trap
       IN /\ books' = [books EXCEPT ![active] = after]
          /\ intact' = IF permitted THEN after # Here ELSE after = Here
          /\ event' = CASE origin # active -> "oldClaim"
                       [] who # "alice" -> "foreign"
                       [] index = 4 -> "repeatIntent"
                       [] index # 1 -> "quarantined"
                       [] trap -> "postTrap"
                       [] Here.state # "swept" -> "notReady"
                       [] Here.receipts = <<>> -> "credit"
                       [] Here.receipts[1].client # key -> "replay"
                       [] OTHER -> "duplicate"
    /\ UNCHANGED <<active, peer, upgraded>>
Credit ==
    /\ Here.state # "empty"
    /\ \E key \in {7,8} : Post(active, "alice", 1, key, FALSE)
WrongOwner == Here.state = "swept" /\ Post(active, "eve", 1, 7, FALSE)
Unassigned == Here.state = "swept" /\ Post(active, "alice", 2, 7, FALSE)
RepeatIntent == Here.state = "swept" /\ Post(active, "alice", 4, 7, FALSE)
OldClaim == active = "L2" /\ Here.state = "swept" /\ Post("L1", "alice", 1, 7, FALSE)
TrapCredit == Here.state = "swept" /\ Here.receipts = <<>> /\ Post(active, "alice", 1, 7, TRUE)

\* Replacement requires posting the accepted transfer from this prefix. A restart preserves
\* the receipt set, accounts, checkpoint and current allowlist generation.
Replace ==
    /\ active = "L1"
    /\ active' = IF Here.receipts # <<>> THEN "L2" ELSE active
    /\ event' = IF active' = active THEN "busy" ELSE "replaced"
    /\ UNCHANGED <<peer, books, upgraded, intact>>
Upgrade ==
    /\ ~upgraded /\ Here.alice > 0
    /\ upgraded' = TRUE
    /\ books' = IF Fault = "forget" THEN [books EXCEPT ![active].receipts = <<>>] ELSE books
    /\ event' = "restored" /\ intact' = (books' = books)
    /\ UNCHANGED <<peer, active>>
Next == IndexCurrent \/ IndexEarlier \/ TrapIndex \/ Sweep \/ RetrySweep
        \/ Credit \/ WrongOwner \/ Unassigned \/ RepeatIntent \/ OldClaim \/ TrapCredit \/ Replace \/ Upgrade

\* Independent oracle for this fixture. Check physical balances of the
\* assigned and unknown subaccounts as well as local rights to spend.
LedgerSafe(l) ==
    LET b == books[l]
        r == peer[l]
        n == IF l = "L1" THEN 100 ELSE 200
        moved == b.state \in {"uncertain", "swept"}
        gross == n+1
    IN /\ b.eve = 0 /\ b.alice \in {0,n} /\ Len(b.receipts) <= 1
       /\ (b.alice = n) = (Len(b.receipts) = 1)
       /\ b.alice > 0 => /\ b.state = "swept"
                         /\ LET t == b.receipts[1]
                            IN /\ t.ledger = l /\ t.user = "alice" /\ t.block = 1
                               /\ t.amount = n /\ t.config = Config(l)
       /\ IF b.state = "empty"
          THEN b.checkpoint.count = 0 /\ b.rows = <<>>
          ELSE /\ b.checkpoint = Tips[l]
               /\ b.rows = <<"quarantine","matched","quarantine","quarantine","repeat","quarantine">>
       /\ r.balances[L!Key(Vault)] = (IF moved THEN n ELSE 0)
       /\ r.balances[L!Key(Assigned)] = (IF moved THEN 3*gross+9 ELSE 4*gross+9)
       /\ r.balances[L!Key(Unknown)] = gross
       /\ Len(r.history) = (IF moved THEN 7 ELSE 6)
       /\ b.alice <= r.balances[L!Key(Vault)]
       /\ r.balances[L!Key(Payer)] + r.balances[L!Key(Other)]
          + r.balances[L!Key(Assigned)] + r.balances[L!Key(Unknown)]
          + r.balances[L!Key(Vault)] + Len(r.history) = 2000

DepositSafety ==
    /\ intact /\ \A l \in Ledgers : LedgerSafe(l)
    /\ active = "L1" => books["L2"] = Empty
    /\ active = "L2" => books["L1"].alice = 100

NeverPosted == ~(event = "credit" /\ books["L1"].alice = 100)
NeverReceiptReplay == ~(event = "replay" /\ active = "L1" /\ Here.alice = 100 /\ upgraded)
NeverUpgrade == ~(event = "restored" /\ Here.alice > 0)
NeverRepeatIntent == ~(event = "repeatIntent" /\ Here.alice = 0)
NeverOldClaim == ~(event = "oldClaim" /\ Here.alice = 0 /\ books["L1"].alice = 100)
NeverUnknown == ~(event = "quarantined" /\ Here.alice = 0)
NeverForeign == ~(event = "foreign" /\ Here.alice = 0)
NeverWrongIndex == ~(event = "index" /\ Here.state = "empty")
NeverSplice == ~(event = "splice" /\ Here.state = "empty")
NeverGap == ~(event = "gap" /\ Here.state = "empty")
NeverWrongAsset == ~(event = "asset" /\ Here.state = "empty")
NeverWrongVersion == ~(event = "config" /\ Here.state = "empty")
NeverWrongSource == ~(event = "source" /\ Here.state = "empty")
NeverStaleTip == ~(event = "stale" /\ Here.state = "empty")
NeverIndexTrap == ~(event = "rollback" /\ Here.state = "empty")
NeverWrongMode == ~(event = "mode" /\ Here.state = "empty")
NeverUntrusted == ~(event = "untrusted" /\ Here.state = "empty")
NeverPostingTrap == ~(event = "postTrap" /\ Here.alice = 0)
NeverBusy == ~(event = "busy" /\ Here.state = "uncertain")
NeverUnconfirmed == ~(event = "notReady" /\ Here.state = "uncertain")
NeverRecovered == ~(event = "recovered" /\ Here.alice = 0)
NeverReplaced == ~(event = "old" /\ active = "L2" /\ books["L1"].alice = 100)
NeverBoth == ~(event = "credit" /\ books["L1"].alice = 100 /\ books["L2"].alice = 200)
=============================================================================
