----------------------------- MODULE AllowancePull -----------------------------
EXTENDS Integers, Sequences
L == INSTANCE ICRCLedger
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES now, fee, ledger, consent, op, phase, retried, other, upgrade, note
vars == <<now, fee, ledger, consent, op, phase, retried, other, upgrade, note>>

\* Ordinary external ledger accounts. Subaccounts, memos, and creation
\* times have opaque labels. A distinct spender subaccount names one intent.
Alice == L!Account("alice", 7)
Sibling == L!Account("alice", 8)
Bob == L!Account("bob", 7)
Spender == L!Account("exchange", 9)
Another == L!Account("exchange", 10)
Reserve == L!Account("exchange", 11)
Keys == {L!Key(a) : a \in {Alice, Sibling, Bob, Spender, Another, Reserve}}
Balances == [k \in Keys |-> IF k[1] = "exchange" THEN 0 ELSE 300000000]
Policy == L!Policy(fee, 3, 0, FALSE)
Grant == [caller |-> "alice",
          arg |-> L!Approve(7, Spender, 100010000, 0, 3, 10000, 71, 0)]
Payment == [caller |-> "exchange",
            arg |-> L!TransferFrom(9, Alice, Reserve, 100000000, 10000, 72, 0)]
Review == [token |-> "ledger-A", intent |-> 9, owner |-> "alice", expires |-> 3,
           approve |-> Grant, pull |-> Payment]
OwnerChange(kind) ==
    LET q == CASE kind = "before" -> 5000
               [] kind = "revoke" -> 0
               [] OTHER -> 100010000
        expected == IF kind = "revoke" THEN 100010000 ELSE 0
    IN [caller |-> "alice", arg |-> L!Approve(7, Spender, q, expected, 3, 10000, 73, 0)]
Run(req) == L!Apply(ledger, Policy, now, req.caller, req.arg)
Effective == L!Allowance(ledger, now, Alice, Spender).amount
Seen(req) == \E i \in DOMAIN ledger.history : ledger.history[i] = req
Paid == Seen(Payment)

Init ==
    /\ now = 0 /\ fee = 10000 /\ ledger = L!Start(Balances)
    /\ consent = Review /\ op = "approve" /\ phase = "ready"
    /\ retried = FALSE /\ other = "none" /\ upgrade = "none" /\ note = "idle"

Tick ==
    /\ phase \in {"ready", "sent", "unknown", "inspect"} /\ now < 4
    /\ now' = now + 1
    /\ UNCHANGED <<fee, ledger, consent, op, phase, retried, other, upgrade, note>>
FeeRise ==
    /\ phase = "sent" /\ fee = 10000 /\ fee' = 20000
    /\ UNCHANGED <<now, ledger, consent, op, phase, retried, other, upgrade, note>>

\* An independent owner operation can arrive between dispatch and ledger
\* execution, or replenish the consumed allowance after a lost reply.
OwnerActs ==
    /\ other = "none" /\ fee = 10000 /\ now < 3
    /\ \/ phase = "sent" /\ ~retried /\ op = "approve" /\ other' = "before"
       \/ phase = "sent" /\ ~retried /\ op = "pull" /\ other' = "revoke"
       \/ phase = "unknown" /\ op = "pull" /\ Paid /\ other' = "restore"
    /\ LET r == Run(OwnerChange(other'))
       IN /\ r.status = "Ok" /\ ledger' = r.state
    /\ UNCHANGED <<now, fee, consent, op, phase, retried, upgrade, note>>

\* The authenticated owner authorizes a pull for the immutable intent.
\* The ledger itself sees the exchange as the transfer_from caller.
Bound(who, request) ==
    /\ (who = consent.owner \/ Fault = "owner")
    /\ request = consent
Invalid == {[Review EXCEPT !.token = "ledger-B"], [Review EXCEPT !.intent = 10],
            [Review EXCEPT !.pull.arg.from = Sibling], [Review EXCEPT !.pull.arg.from = Bob],
            [Review EXCEPT !.pull.arg.sub = 10], [Review EXCEPT !.pull.arg.to = Another],
            [Review EXCEPT !.pull.arg.amount = 100000001]}
\* Probe a conflicting call. A rejected request leaves the original
\* pending record available. The next valid operation can still proceed.
ConflictingCall ==
    /\ op = "pull" /\ phase = "ready" /\ now < 3 /\ note # "foreign"
    /\ note' = IF Bound("bob", Review) \/ (\E c \in Invalid : Bound("alice", c))
               THEN "acceptedOther" ELSE "foreign"
    /\ UNCHANGED <<now, fee, ledger, consent, op, phase, retried, other, upgrade>>

Send ==
    /\ phase \in {"ready", "unknown"} /\ now < consent.expires
    /\ Bound("alice", Review) /\ fee = 10000
    /\ phase' = "sent" /\ retried' = (phase = "unknown")
    /\ note' = "sent"
    /\ UNCHANGED <<now, fee, ledger, consent, op, other, upgrade>>

\* A successful peer turn may have no usable reply. A dropped first call
\* has the same local status. One identical retry is allowed. A later
\* rejection while uncertain cannot settle the earlier result.
Drop ==
    /\ phase = "sent" /\ ~retried
    /\ phase' = "unknown" /\ note' = "missing"
    /\ UNCHANGED <<now, fee, ledger, consent, op, retried, other, upgrade>>
Wire ==
    LET req == consent[op]
    IN CASE Fault = "expected" /\ other = "before" -> [req EXCEPT !.arg.expected = L!None]
         [] Fault = "fee" /\ fee = 20000 -> [req EXCEPT !.arg.fee = L!None]
         [] Fault = "refresh" /\ retried /\ other = "restore" -> [req EXCEPT !.arg.memo = 74]
         [] OTHER -> req
Peer ==
    /\ phase = "sent"
    /\ \E lost \in BOOLEAN :
        LET r == Run(Wire)
            accepted == r.status \in {"Ok", "Duplicate"}
            known == accepted /\ ~lost
        IN /\ lost => r.status = "Ok"
           /\ ledger' = r.state
           /\ op' = IF known THEN "pull" ELSE op
           /\ phase' = IF known THEN (IF op = "approve" THEN "ready" ELSE "paid")
                       ELSE IF lost /\ ~retried THEN "unknown"
                       ELSE IF retried /\ (lost \/ op = "approve" \/ Fault # "refusal")
                       THEN "inspect"
                       ELSE "failed"
           /\ retried' = IF known /\ op = "approve" THEN FALSE ELSE retried
           /\ note' = IF lost THEN "missing" ELSE r.status
    /\ UNCHANGED <<now, fee, consent, other, upgrade>>

\* Only an authenticated exact match can close uncertainty. No terminal
\* failure is inferred from absence. This model has no balance credit step.
Reconcile ==
    /\ phase \in {"unknown", "inspect"} /\ Seen(consent[op])
    /\ phase' = IF op = "approve" THEN "ready" ELSE "paid"
    /\ op' = "pull" /\ retried' = FALSE /\ note' = "verified"
    /\ UNCHANGED <<now, fee, ledger, consent, other, upgrade>>
Upgrade ==
    /\ phase = "unknown" /\ upgrade = "none" /\ upgrade' = op
    /\ consent' = IC!Commit(consent,
         IF Fault = "upgrade" THEN [consent EXCEPT !.pull.arg.sub = 10]
         ELSE consent, TRUE, TRUE)
    /\ UNCHANGED <<now, fee, ledger, op, phase, retried, other, note>>

Next == Tick \/ FeeRise \/ OwnerActs \/ ConflictingCall \/ Send \/ Drop
        \/ Peer \/ Reconcile \/ Upgrade \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Reconstruct accepted histories independently of attempt and reply
\* statuses. Extra customer approvals consume their own ledger fee.
Expected ==
    CASE other = "before" -> <<OwnerChange("before")>>
      [] other = "revoke" -> <<Grant, OwnerChange("revoke")>>
      [] other = "restore" -> <<Grant, Payment, OwnerChange("restore")>>
      [] Paid -> <<Grant, Payment>>
      [] Seen(Grant) -> <<Grant>>
      [] OTHER -> <<>>
Remaining ==
    CASE now >= 3 -> 0
      [] other = "before" -> 5000
      [] other = "restore" -> 100010000
      [] other = "revoke" \/ Paid \/ ~Seen(Grant) -> 0
      [] OTHER -> 100010000

AllowanceSafety ==
    /\ consent = Review /\ note # "acceptedOther"
    /\ ledger.history = Expected /\ Effective = Remaining
    /\ op = "pull" => Seen(Grant)
    /\ phase = "paid" => Paid
    /\ phase = "failed" => ~Seen(consent[op])
    /\ ledger.balances[L!Key(Alice)] = 300000000 - 10000 * Len(ledger.history)
                                       - (IF Paid THEN 100000000 ELSE 0)
    /\ ledger.balances[L!Key(Reserve)] = (IF Paid THEN 100000000 ELSE 0)
    /\ \A a \in {Sibling, Bob, Spender, Another} :
           ledger.balances[L!Key(a)] = Balances[L!Key(a)]
    /\ \A a \in {Sibling, Bob} : L!Allowance(ledger, now, a, Spender).amount = 0
    /\ L!Allowance(ledger, now, Alice, Another).amount = 0

NeverPaid == ~(phase = "paid" /\ other = "none" /\ note = "Ok")
NeverPreexisting == ~(note = "AllowanceChanged" /\ Effective = 5000)
NeverRevocation == ~(other = "revoke" /\ note = "InsufficientAllowance" /\ now < 3)
NeverExpire == ~(now = 3 /\ note = "InsufficientAllowance" /\ other = "none")
NeverExpiredApproval == ~(now = 3 /\ note = "Expired")
NeverFeeRise == ~(op = "pull" /\ note = "BadFee" /\ phase = "failed")
NeverScopeRefusal == ~(note = "foreign" /\ Effective = 100010000)
NeverApprovalRetry == ~(upgrade = "approve" /\ op = "pull" /\ note = "Duplicate" /\ phase = "ready")
NeverRestored == ~(upgrade = "pull" /\ other = "restore" /\ note = "Duplicate"
                   /\ phase = "paid" /\ Effective = 100010000)
NeverNoCommit == ~(op = "pull" /\ retried /\ phase = "paid" /\ note = "Ok")
NeverNotRuledOut == ~(note = "TooOld" /\ phase = "inspect" /\ Paid)
NeverVerified == ~(phase = "paid" /\ note = "verified" /\ now = 4)
===============================================================================
