------------------------------ MODULE TopUp ------------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES book, vault, calls, event, initialAge
vars == <<book, vault, calls, event, initialAge>>

\* One active member requests +1 and +2 against the same stake. The
\* ledger observation and callback are different IC messages. No lock,
\* debit or journal entry is needed to read the balance.
Ids == 1..2
Old == 3
Cap == 4
InitialDelay == 2
InitialLinks == <<5, 6>>
InitialBallot == <<Old, initialAge, InitialDelay, InitialLinks>>
Blank == [stage |-> "Unused", expected |-> 0, epoch |-> 0, age |-> 0,
          delay |-> 0, observed |-> 0]
Init ==
    /\ initialAge \in {0, 7}
    /\ book = [stake |-> Old, epoch |-> 0, age |-> initialAge, delay |-> InitialDelay,
               mode |-> "Locked", links |-> InitialLinks, ballot |-> <<>>,
               winner |-> 0, writes |-> 0]
    /\ vault \in Old..(Old + 3)
    /\ calls = [i \in Ids |-> Blank]
    /\ event = "Init"

Refuse(reason) ==
    /\ event' = reason
    /\ UNCHANGED <<book, vault, calls>>

Start(i, actor) ==
    IF actor # "Owner" THEN Refuse("Outsider")
    ELSE IF i = 0 THEN Refuse("Zero")
    ELSE IF book.stake # Old THEN Refuse("Repeat")
    ELSE IF book.mode \notin {"Locked", "Charged"} THEN Refuse("Busy")
    ELSE /\ calls[i].stage = "Unused"
         /\ calls' = [calls EXCEPT ![i] = [Blank EXCEPT !.stage = "Reading",
              !.expected = book.stake, !.epoch = book.epoch,
              !.delay = book.delay, !.age = book.age]]
         /\ UNCHANGED <<book, vault, event>>

Observe(i) ==
    /\ calls[i].stage = "Reading"
    /\ calls' = [calls EXCEPT ![i].stage = "Reply", ![i].observed = vault]
    /\ UNCHANGED <<book, vault, event>>

\* A scan or the first mutation takes the preimage for an older poll.
Freeze(b) ==
    IF b.ballot # <<>> THEN b ELSE
    [b EXCEPT !.ballot = <<b.stake, b.age, b.delay, b.links>>]
Scan ==
    /\ book.ballot = <<>> /\ book' = Freeze(book)
    /\ UNCHANGED <<vault, calls, event>>

\* At most one competing edit while the observations are outstanding.
\* Withdrawing abstracts dissolution and admission of the owner payout.
\* Relocking changes the age origin even at the same remaining delay.
Interfere ==
    /\ book.writes = 0 /\ book.mode = "Locked"
    /\ book.delay = InitialDelay /\ book.age = initialAge
    /\ \E i \in Ids : calls[i].stage \in {"Reading", "Reply"}
    /\ \E edit \in {"Held", "Charged", "Dissolving", "Withdrawing", "Extend", "Relock"} :
        /\ book' = CASE edit = "Extend" -> [Freeze(book) EXCEPT !.delay = @ + 1]
                       [] edit = "Relock" -> [Freeze(book) EXCEPT !.age = 0]
                       [] edit = "Withdrawing" -> [Freeze(book) EXCEPT !.mode = edit, !.epoch = @ + 1]
                       [] OTHER -> [Freeze(book) EXCEPT !.mode = edit]
        /\ event' = edit
    /\ UNCHANGED <<vault, calls>>

Credit(i, observed) ==
    LET amount == IF Fault = "Sweep" THEN observed ELSE book.stake + i
        age == IF book.age > Cap THEN Cap ELSE book.age
        adjusted == IF Fault = "Inherit" THEN age ELSE (age * book.stake) \div amount
        base == IF Fault = "Rewrite" THEN book ELSE Freeze(book)
        updated == [base EXCEPT !.stake = amount, !.age = adjusted, !.epoch = @ + 1,
                     !.winner = i, !.writes = @ + 1]
    IN IF Fault = "Rewrite" THEN Freeze(updated) ELSE updated

Return(i, outcome) ==
    /\ calls[i].stage = "Reply"
    /\ LET c == calls[i]
           valid == book.epoch = c.epoch /\ book.stake = c.expected
           locked == book.mode \in {"Locked", "Charged"} /\ c.age = book.age /\ c.delay = book.delay
           funded == c.observed >= c.expected + i
           decision == IF outcome = "Unavailable" THEN "Unavailable"
                       ELSE IF ~valid /\ Fault # "Stale" THEN "Stale"
                       ELSE IF ~locked /\ Fault # "Relock" THEN "Changed"
                       ELSE IF ~funded THEN "Low"
                       ELSE outcome
           commit == decision \in {"Applied", "Lost", "Trap"}
       IN /\ book' = IC!Commit(book, Credit(i, c.observed), commit /\ outcome # "Trap", TRUE)
          /\ event' = decision
    /\ calls' = [calls EXCEPT ![i].stage = "Done"]
    /\ UNCHANGED vault

Step ==
    \/ \E i \in Ids : Start(i, "Owner") \/ Observe(i) \/
                       (\E outcome \in {"Unavailable","Applied","Trap","Lost"} : Return(i, outcome))
    \/ Start(0, "Owner") \/ Start(1, "Other")
    \/ Interfere \/ Scan \/ UNCHANGED vars
Next == /\ UNCHANGED initialAge /\ Step
Spec == Init /\ [][Next]_vars

TopUpSafe ==
    /\ book.writes <= 1 /\ book.stake <= vault
    /\ book.ballot \in {<<>>, InitialBallot}
    /\ book.links = InitialLinks
    /\ IF book.writes = 0 THEN book.stake = Old /\ book.winner = 0
       ELSE /\ book.mode \in {"Locked", "Charged"}
            /\ book.epoch = 1 /\ book.ballot = InitialBallot
            /\ book.winner \in Ids /\ book.stake = Old + book.winner
            /\ LET c == calls[book.winner]
                   age == IF c.age > Cap THEN Cap ELSE c.age
               IN /\ c.stage = "Done" /\ c.observed >= book.stake
                  /\ c.delay = book.delay
                  /\ book.age * book.stake <= age * Old
                  /\ (book.age + 1) * book.stake > age * Old

NeverPartial == ~(event = "Applied" /\ book.stake = 4 /\ vault = 6 /\ book.age = 3)
NeverFresh == ~(event = "Applied" /\ book.delay > InitialDelay)
NeverRace == ~(event = "Stale" /\ book.winner = 2 /\ vault = 6 /\ initialAge = 0)
NeverFee == ~(event = "Applied" /\ book.mode = "Charged" /\ book.writes = 1)
NeverHold == ~(event = "Changed" /\ book.mode = "Held")
NeverExtend == ~(event = "Changed" /\ book.delay > InitialDelay)
NeverRelock == ~(event = "Changed" /\ initialAge = 7 /\ book.age = 0 /\ book.mode = "Locked")
NeverExit == ~(event = "Stale" /\ book.mode = "Withdrawing")
NeverLow == ~(event = "Low" /\ vault = 4)
NeverTrap == ~(event = "Trap" /\ book.writes = 0)
NeverUnavailable == ~(event = "Unavailable" /\ book.writes = 0)
NeverLost == ~(event = "Lost" /\ book.writes = 1)
NeverRetry == ~(event = "Repeat" /\ book.writes = 1)
NeverOutsider == event # "Outsider"
NeverZero == event # "Zero"
===============================================================================
