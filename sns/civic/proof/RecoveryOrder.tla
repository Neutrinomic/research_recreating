--------------------------- MODULE RecoveryOrder ---------------------------
EXTENDS Integers, Sequences
IC == INSTANCE ICRules
L == INSTANCE ICRCLedger
CONSTANT Fault
VARIABLES now, ledger, retry, lookups, local
vars == <<now, ledger, retry, lookups, local>>

\* Start at one blocked Transfer after the retry backoff. The first call
\* either reached the ledger or did not. The original effect cannot be
\* inferred from the missing response. Prior block zero differs only in memo.
Source == L!Account("DAO", 7)
Wallet == L!Account("member", 0)
Policy == L!Policy(1, 2, 0, TRUE)
Debit == L!Transfer(Source.sub, Wallet, 3, 1, 42, 0)
Expected == [caller |-> Source.owner, arg |-> Debit]
Prior == [Expected EXCEPT !.arg.memo = 41]
Balances == [k \in {L!Key(Source), L!Key(Wallet)} |-> IF k = L!Key(Source) THEN 13 ELSE 0]
Before == L!Apply(L!Start(Balances), Policy, 0, Prior.caller, Prior.arg).state
After == L!Apply(Before, Policy, 0, Source.owner, Debit).state

Init ==
    /\ now = 1 /\ ledger \in {Before, After}
    /\ retry = "Idle" /\ lookups = [i \in 1..3 |-> "Sent"]
    /\ local = [stage |-> "Blocked", receipt |-> L!None,
                funds |-> 0, council |-> 0, fundsHold |-> 1, councilHold |-> 1]

Expire ==
    /\ now = 1 /\ now' = 2
    /\ UNCHANGED <<ledger, retry, lookups, local>>

\* At 2 the application's cutoff has passed. An in-flight retry can still
\* be delivered to the ledger. The SDK deduplicates by the original request.
Resume ==
    /\ retry = "Idle" /\ local.stage = "Blocked"
    /\ retry' = IF now < 2 THEN "Sent" ELSE "Expired"
    /\ UNCHANGED <<now, ledger, lookups, local>>
Post ==
    /\ retry = "Sent"
    /\ LET result == L!Apply(ledger, Policy, now, Source.owner, Debit)
       IN /\ ledger' = result.state
          /\ retry' = IF result.value = 1 THEN result.status ELSE "WrongBlock"
    /\ UNCHANGED <<now, lookups, local>>

\* A resend callback can schedule Account, but the history path can
\* already have consumed this visit. A late reply cannot reschedule it.
Resolve(s) == IF s.stage = "Blocked" THEN [s EXCEPT !.stage = "Account"] ELSE s
RetryReply ==
    /\ retry \in {"Duplicate", "Ok"}
    /\ local' = Resolve(local)
    /\ retry' = IF local.stage = "Blocked" THEN "Resolved" ELSE "Late"
    /\ UNCHANGED <<now, ledger, lookups>>

\* Two independent callers request index 1. A third offers stale index 0.
\* Read and callback are separate turns. A previously empty response can
\* arrive after a later credit or even after the journal is finalized.
Read(i) ==
    /\ lookups[i] = "Sent"
    /\ LET n == IF i = 3 THEN 1 ELSE 2
           reply == IF n > Len(ledger.history) THEN "Missing"
                    ELSE IF ledger.history[n] = Expected THEN "Match" ELSE "Mismatch"
       IN lookups' = [lookups EXCEPT ![i] = reply]
    /\ UNCHANGED <<now, ledger, retry, local>>
Finish(s) ==
    IF s.receipt = 1 /\ Fault # "FinishAgain" THEN s
    ELSE [s EXCEPT !.receipt = 1, !.funds = @ + 1, !.fundsHold = @ - 1]
HistoryReply(i) ==
    /\ lookups[i] \in {"Match", "Missing", "Mismatch"}
    /\ IF lookups[i] = "Match"
       THEN /\ local' = Resolve(Finish(local))
            /\ lookups' = [lookups EXCEPT ![i] = "Verified"]
       ELSE /\ local' = IF Fault = "ReleaseMissing" /\ lookups[i] = "Missing"
                        THEN [local EXCEPT !.councilHold = 0] ELSE local
            /\ lookups' = [lookups EXCEPT ![i] = "Refused"]
    /\ UNCHANGED <<now, ledger, retry>>

\* Account finishes Funds idempotently and settles Council in the same
\* IC turn. A trap after preparing the changes discards both local writes.
Account ==
    /\ local.stage = "Account"
    /\ LET settled == [Finish(local) EXCEPT !.stage = "Done",
                          !.council = @ + 1, !.councilHold = @ - 1]
       IN \E ok \in BOOLEAN : local' = IC!Commit(local, settled, ok, TRUE)
    /\ UNCHANGED <<now, ledger, retry, lookups>>

ReadHistory == \E i \in DOMAIN lookups : Read(i)
ReceiveHistory == \E i \in DOMAIN lookups : HistoryReply(i)
Next == Expire \/ Resume \/ Post \/ RetryReply \/ Account
        \/ ReadHistory \/ ReceiveHistory
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

Debits == Len(ledger.history) - 1
RecoverySafe ==
    /\ retry \in {"Idle", "Sent", "Expired", "Ok", "Duplicate", "Resolved", "Late"}
    /\ Debits \in 0..1 /\ ledger.history[1] = Prior
    /\ (Debits = 1 => ledger.history[2] = Expected)
    /\ ledger.balances[L!Key(Source)] = 9 - 4*Debits
    /\ ledger.balances[L!Key(Wallet)] = 3 + 3*Debits
    /\ local.council \in 0..local.funds /\ local.funds \in 0..Debits
    /\ local.fundsHold = 1 - local.funds /\ local.councilHold = 1 - local.council
    /\ local.receipt = IF local.funds = 1 THEN 1 ELSE L!None
    /\ (local.stage = "Done") = (local.council = 1)
    /\ (local.stage # "Blocked" => Debits = 1)
    /\ (local.stage = "Blocked" => local.funds = 0)
    /\ lookups[3] # "Verified"

NeverHistoryFirst == ~(local.stage = "Account" /\ retry = "Duplicate" /\ local.funds = 1)
NeverRetryFirst == ~(local.stage = "Account" /\ retry = "Resolved" /\ local.funds = 0)
NeverLateReply == ~(retry = "Late" /\ local.stage = "Done" /\ lookups[1] = "Verified"
                    /\ lookups[2] = "Verified" /\ lookups[3] = "Refused")
NeverExpiredHeld == ~(retry = "Expired" /\ Debits = 0 /\ local.stage = "Blocked"
                      /\ \A i \in DOMAIN lookups : lookups[i] = "Refused")
NeverLateCredit == ~(retry = "Ok" /\ now = 2 /\ lookups[1] = "Missing")
NeverExpiredRecovery == ~(retry = "Expired" /\ local.stage = "Done")
=============================================================================
