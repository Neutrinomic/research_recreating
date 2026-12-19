--------------------------- MODULE PortionExit ---------------------------
EXTENDS Integers, Sequences
IC == INSTANCE ICRules
L == INSTANCE ICRCLedger
CONSTANT Fault
VARIABLES liability, unlocked, book, ledger, event
vars == <<liability, unlocked, book, ledger, event>>

\* One selected neuron. The uncredited surplus and the locked sibling
\* neuron in its own subaccount are unavailable to this withdrawal.
Stake == 8
Surplus == 4
Locked == 8
Fee == 1
Source == L!Account("DAO", 7)
Sibling == L!Account("DAO", 8)
Owner == L!Account("member", 0)
Treasury == L!Account("DAO", 0)
Policy == L!Policy(Fee, 2, 0, TRUE)
Opening == [k \in {L!Key(Source), L!Key(Sibling), L!Key(Owner), L!Key(Treasury)} |->
             CASE k = L!Key(Source) -> Stake + Surplus
               [] k = L!Key(Sibling) -> Locked [] OTHER -> 0]
Paid(a) == ledger.balances[L!Key(a)]
Pending == book.phase # "Free"
Transfer == L!Transfer(Source.sub, IF book.sweep THEN Treasury ELSE Owner,
                       book.gross-Fee, Fee, book.gen, 0)

Init ==
    /\ liability \in {0, 2} /\ unlocked = FALSE
    /\ book = [stake |-> Stake, debt |-> liability, phase |-> "Free",
               gen |-> 0, gross |-> 0, sweep |-> FALSE]
    /\ ledger = L!Start(Opening)
    /\ event = "Begin"

Unlock ==
    /\ ~unlocked /\ unlocked' = TRUE /\ event' = "Unlock"
    /\ UNCHANGED <<liability, book, ledger>>

\* A prior fee sweep has its own debit and request generation. After that
\* receipt, the owner can select a portion or the entire residual stake.
\* A stale request may return a saved execution but cannot start a new one.
Submit(caller, expected, sweep, amount) ==
    LET residual == book.stake - amount
        allowed == CASE caller # Owner.owner /\ Fault # "Owner" -> "Unauthorized"
                     [] ~unlocked /\ Fault # "Early" -> "Locked"
                     [] Pending -> "Busy"
                     [] expected # book.gen /\ Fault # "Replay" -> "Stale"
                     [] amount <= Fee -> "TooSmall"
                     [] sweep /\ amount # book.debt -> "WrongDebt"
                     [] ~sweep /\ book.debt > 0 /\ Fault # "Debt" -> "DebtDue"
                     [] residual < 0 -> "Excess"
                     [] residual \in 1..Fee /\ Fault # "Dust" -> "Dust"
                     [] OTHER -> "Held"
        next == [book EXCEPT !.phase = "Sending", !.gen = @+1,
                             !.gross = amount, !.sweep = sweep]
    IN /\ book' = IC!Commit(book, next, allowed = "Held", TRUE)
       /\ event' = IF allowed = "Held" /\
                    (caller # Owner.owner \/ expected # book.gen) THEN "BadRequest" ELSE allowed
       /\ UNCHANGED <<liability, unlocked, ledger>>

Request ==
    \/ \E amount \in {1,2,3,book.stake-1,book.stake,book.stake+1} :
         Submit(Owner.owner,book.gen,FALSE,amount)
    \/ Submit(Owner.owner,book.gen,TRUE,book.debt)
    \/ Submit("other",book.gen,FALSE,2)
    \/ /\ book.gen > 0 /\ Submit(Owner.owner,book.gen-1,FALSE,2)

\* A failed invocation never changes the ledger. An unanswered successful
\* invocation and an outage both leave the same durable hold at Civic.
Outage ==
    /\ book.phase = "Sending"
    /\ book' = [book EXCEPT !.phase = "Blocked"]
    /\ event' = "Unavailable"
    /\ UNCHANGED <<liability, unlocked, ledger>>

Deliver ==
    /\ book.phase \in {"Sending", "Blocked"}
    /\ LET retry == book.phase = "Blocked"
           arg == CASE Fault = "Rememo" /\ retry /\ Len(ledger.history) = book.gen ->
                        [Transfer EXCEPT !.memo = 99]
                    [] Fault = "Sibling" -> [Transfer EXCEPT !.sub = Sibling.sub]
                    [] OTHER -> Transfer
           result == L!Apply(ledger, Policy, 1, Source.owner, arg)
       IN /\ result.status \in {"Ok","Duplicate"}
          /\ ledger' = result.state
          /\ \E lost \in BOOLEAN :
               /\ book' = [book EXCEPT !.phase = IF lost THEN "Blocked" ELSE "Verified"]
               /\ event' = IF lost THEN "Lost" ELSE IF ~retry THEN "Reply"
                           ELSE IF result.status = "Duplicate" THEN "Duplicate" ELSE "Retry"
          /\ UNCHANGED <<liability, unlocked>>

Reconcile ==
    /\ book.phase = "Blocked"
    /\ \E index \in 0..Len(ledger.history) :
        LET matches == index > 0 /\ ledger.history[index] = [caller |-> Source.owner, arg |-> Transfer]
        IN /\ book' = IF matches THEN [book EXCEPT !.phase = "Verified"]
                      ELSE IF Fault = "Release" THEN [book EXCEPT !.phase = "Free"] ELSE book
           /\ event' = IF matches THEN "Recovered" ELSE "NoMatch"
           /\ UNCHANGED <<liability, unlocked, ledger>>

\* Funds and Council finish in one accounting turn, or both roll back.
Account ==
    /\ book.phase = "Verified"
    /\ LET next == [book EXCEPT !.phase = "Free", !.stake = @-book.gross,
                                !.debt = IF book.sweep THEN 0 ELSE @]
       IN \E returns \in BOOLEAN :
           /\ book' = IC!Commit(book, next, returns, TRUE)
           /\ event' = IF returns THEN "Applied" ELSE "Trap"
    /\ UNCHANGED <<liability, unlocked, ledger>>

Next == Unlock \/ Request \/ Outage \/ Deliver \/ Reconcile \/ Account \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* At most one debit is awaiting local accounting. Stake includes all
\* outstanding fees until their exact receipt. The protected balance is
\* checked independently of both the request amount and ledger dedup.
Debits == Len(ledger.history)
Outstanding == Pending /\ Debits = book.gen
PortionSafe ==
    /\ event # "BadRequest"
    /\ (book.stake = 0 \/ book.stake > Fee)
    /\ book.debt \in {0, liability}
    /\ (Pending => unlocked /\ book.gross > Fee /\ book.gross <= book.stake
        /\ (book.gross = book.stake \/ book.stake - book.gross > Fee)
        /\ (book.sweep = (book.debt > 0)))
    /\ (~unlocked => book.gen = 0)
    /\ book.gen = Debits + (IF Pending /\ ~Outstanding THEN 1 ELSE 0)
    /\ (book.phase = "Verified" => Outstanding)
    /\ (Outstanding => ledger.history[book.gen] = [caller |-> Source.owner, arg |-> Transfer])
    /\ Paid(Sibling) = Locked
    /\ Paid(Source) = Surplus + book.stake - (IF Outstanding THEN book.gross ELSE 0)
    /\ Paid(Treasury) = (IF liability = 0 \/ (book.debt > 0 /\ ~Outstanding) THEN 0 ELSE liability-Fee)
    /\ Paid(Source) + Paid(Treasury) + Paid(Owner) + Fee*Debits = Stake + Surplus
    /\ (book.stake = 0 => ~Pending /\ Paid(Source) = Surplus /\ book.debt = 0)
    /\ (unlocked /\ ~Pending /\ book.stake > Fee =>
        ENABLED (Submit(Owner.owner, book.gen, book.debt > 0,
                        IF book.debt > 0 THEN book.debt ELSE book.stake) /\ event' = "Held"))

NeverLocked == event # "Locked"
NeverDust == event # "Dust"
NeverStale == ~(event = "Stale" /\ Paid(Owner) > 0 /\ book.stake > Fee)
NeverOutageRetry == ~(event = "Retry" /\ book.gross < book.stake /\ ~book.sweep)
NeverDuplicate == ~(event = "Duplicate" /\ book.gross < book.stake /\ ~book.sweep)
NeverRecovered == ~(event = "Recovered" /\ book.gross < book.stake /\ ~book.sweep)
NeverUnmatched == ~(event = "NoMatch" /\ Outstanding /\ ~book.sweep)
NeverRemainder == ~(~Pending /\ book.stake = Fee+1 /\ Paid(Treasury) > 0 /\ Paid(Owner) > 0)
NeverFullExit == ~(book.stake = 0 /\ liability > 0 /\ Debits = 3)
NeverRepeated == ~(book.stake = 0 /\ liability = 0 /\ Debits = 4)
=============================================================================
