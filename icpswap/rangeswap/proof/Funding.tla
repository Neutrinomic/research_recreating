------------------------------ MODULE Funding ------------------------------
EXTENDS Integers, Sequences
L == INSTANCE ICRCLedger
IC == INSTANCE ICRules
CONSTANT RecreditEvidence
VARIABLES ledger, op, answer, callback, replay, evidence
vars == <<ledger, op, answer, callback, replay, evidence>>

\* J3/J8. One fixed pool, one request ID, a default wallet and a fee of 1.
\* Approve 5 to pull 4. Revocation races the ledger turn, even after dispatch.
Wallet == L!Account("Ada", L!None)
Pool == L!Account("RangeSwap", L!None)
Policy == L!Policy(1, 1, 0, TRUE)
StartFunds == [k \in {L!Key(Wallet), L!Key(Pool)} |-> IF k = L!Key(Wallet) THEN 10 ELSE 0]
Approval(n, expected, memo) == L!Approve(L!None, Pool, n, expected, L!None, 1, memo, 0)
Approved == L!Apply(L!Start(StartFunds), Policy, 0, "Ada", Approval(5, 0, 1)).state
Intent == [owner |-> "Ada", id |-> 7, amount |-> 4, minimum |-> 3]
Pull(i) == L!TransferFrom(L!None, L!Account(i.owner, L!None), Pool, i.amount, 1, i.id, 0)
Request == [caller |-> Pool.owner, arg |-> Pull(Intent)]
Receipt == \E j \in DOMAIN ledger.history : ledger.history[j] = Request

Init ==
    /\ ledger = Approved
    /\ op = [intent |-> Intent, phase |-> "New", sends |-> 0, locked |-> 0]
    /\ answer = "Pending" /\ callback = "Pending"
    /\ replay = [who |-> "Ada", minimum |-> 3, result |-> "None"] /\ evidence = 0

Submit ==
    /\ op.phase = "New"
    /\ \E ok \in BOOLEAN :
        op' = IF IC!Dispatched(TRUE, 0, ok, TRUE)
              THEN [op EXCEPT !.phase = "Pulling", !.sends = @ + 1] ELSE op
    /\ UNCHANGED <<ledger, answer, callback, replay, evidence>>

\* A caller trying to resume Ada's operation must be Ada. A different
\* principal's own namespace is outside this one-operation projection.
Resume ==
    /\ op.phase # "New"
    /\ \E caller \in {"Ada", "Bo"}, minimum \in {2,3} :
        LET terms == [Intent EXCEPT !.minimum = minimum]
            status == IF caller # op.intent.owner THEN "Denied"
                      ELSE IF terms # op.intent THEN "Conflict" ELSE "Saved"
        IN replay' = [who |-> caller, minimum |-> minimum, result |-> status]
    /\ UNCHANGED <<ledger, op, answer, callback, evidence>>

Revoke ==
    /\ L!Allowance(ledger, 0, Wallet, Pool).amount = 5
    /\ ledger' = L!Apply(ledger, Policy, 0, "Ada", Approval(0, 5, 2)).state
    /\ UNCHANGED <<op, answer, callback, replay, evidence>>

Peer ==
    /\ op.phase = "Pulling" /\ answer = "Pending"
    /\ LET result == L!Apply(ledger, Policy, 0, Pool.owner, Pull(op.intent))
       IN /\ ledger' = result.state /\ answer' = result.status
    /\ UNCHANGED <<op, callback, replay, evidence>>

Credit(r) == [r EXCEPT !.phase = "Funded", !.locked = @ + r.intent.amount]
Unknown(r) == [r EXCEPT !.phase = "Unknown"]
Reply ==
    /\ answer # "Pending" /\ callback = "Pending"
    /\ \E how \in {"Normal", "Lost", "Trapped"} :
        LET tentative == IF answer = "Ok" THEN Credit(op) ELSE [op EXCEPT !.phase = "Refused"]
        IN /\ op' = IC!HandleResponse(op, tentative, Unknown, how # "Lost", how = "Normal", TRUE)
           /\ callback' = how
    /\ UNCHANGED <<ledger, answer, replay, evidence>>

\* Only matching final evidence can resolve a lost success. No matching
\* receipt leaves the operation unresolved. Permit two observations of it.
Observe ==
    /\ callback # "Pending" /\ Receipt /\ evidence < 2
    /\ op' = IF op.phase = "Funded" /\ ~RecreditEvidence THEN op ELSE Credit(op)
    /\ evidence' = evidence + 1
    /\ UNCHANGED <<ledger, answer, callback, replay>>

Next == Submit \/ Resume \/ Revoke \/ Peer \/ Reply \/ Observe \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeFunding ==
    /\ op.intent = Intent /\ op.sends <= 1
    /\ (replay.who # Intent.owner => replay.result = "Denied")
    /\ (replay.who = Intent.owner /\ replay.minimum # Intent.minimum => replay.result = "Conflict")
    /\ (replay.result = "Saved" => replay.who = Intent.owner /\ replay.minimum = Intent.minimum)
    /\ op.locked = (IF op.phase = "Funded" THEN Intent.amount ELSE 0)
    /\ op.locked <= ledger.balances[L!Key(Pool)]
    /\ ledger.balances[L!Key(Pool)] = (IF Receipt THEN Intent.amount ELSE 0)
    /\ ledger.balances[L!Key(Wallet)] + ledger.balances[L!Key(Pool)] + Len(ledger.history) = 10
    /\ (op.phase = "Refused" => ~Receipt)

NeverFunded == ~(callback = "Normal" /\ op.phase = "Funded")
NeverRecovered == ~(callback = "Lost" /\ op.phase = "Funded" /\ evidence = 1)
NeverRevoked == ~(answer = "InsufficientAllowance" /\ op.phase = "Refused")
NeverReplay == ~(replay.result = "Saved" /\ callback = "Trapped" /\ evidence = 2 /\ op.locked = 4)
NeverConflict == ~(replay.result = "Conflict" /\ op.phase = "Funded")
============================================================================
