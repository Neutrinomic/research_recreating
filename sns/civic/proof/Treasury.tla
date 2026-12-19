---------------------------- MODULE Treasury ----------------------------
EXTENDS Naturals, FiniteSets, ICRules
Clock == INSTANCE ICClock
CONSTANT ReleaseOnTimeout
VARIABLES clock, opening, dao, sent, ledger, reply
vars == <<clock, opening, dao, sent, ledger, reply>>

\* Three competing proposals decided on day 1. Two adopted, one rejected.
\* A prior grant was paid and confirmed that day. One unit = 5% of genesis
\* treasury, counting the entire ledger debit. Zero means no timestamp.
Grants == 1..3
Adopted == {1, 2}
Genesis == 20
Cap == Genesis \div 10
Prior == 1
Ready == 2
Window == 7
Expiry == Ready + Window
Day == Clock!Now(clock, "DAO")
Count(b) == IF b THEN 1 ELSE 0

\* The executor supplies only the grant ID. The pinned ledger binds each
\* distinct recipient and amount. Transfer.tla refines the receipt protocol.
\* sent tracks the true dispatch history, independent of the DAO's hold.
Paid == {g \in Grants : ledger.at[g] # 0}
Confirmed == {g \in Grants : dao.at[g] # 0}
Outstanding == {g \in Grants : sent[g] # 0} \ Confirmed
Recent == Count(Day < Prior + Window) +
          Cardinality({g \in Confirmed : Day < dao.at[g] + Window})

\* Earlier out-of-window debits may have left only one unit.
Init ==
    /\ clock = Clock!Start({"DAO"}, 1)
    /\ opening \in {1, Genesis - 1}
    /\ sent = [g \in Grants |-> 0]
    /\ dao = [free |-> opening, hold |-> 0, unknown |-> FALSE, at |-> sent]
    /\ ledger = [cash |-> opening, at |-> sent]
    /\ reply = "None"

Tick ==
    /\ \E d \in {2, 7, 8, 9, 10} :
        /\ Day < d
        /\ clock' = Clock!Advance(clock, "DAO", d)
    /\ UNCHANGED <<opening, dao, sent, ledger, reply>>

\* Serialize grants. Check budget at dispatch, charging rolling spend
\* from confirmation time. Expiry closes admission, never reconciliation.
Status(g) ==
    IF g \notin Adopted THEN "Rejected"
    ELSE IF g \in Confirmed THEN "AlreadyPaid"
    ELSE IF dao.hold = g THEN "Pending"
    ELSE IF Day < Ready THEN "TooSoon"
    ELSE IF ~Clock!Live(clock, "DAO", Expiry) THEN "Expired"
    ELSE IF dao.hold # 0 THEN "Busy"
    ELSE IF dao.free < 1 THEN "Short"
    ELSE IF Recent >= Cap THEN "Capped"
    ELSE "Ready"

Execute(g) ==
    /\ UNCHANGED <<clock, opening, ledger>>
    /\ IF Status(g) # "Ready"
       THEN /\ UNCHANGED <<dao, sent>>
            /\ reply' = Status(g)
       ELSE \E returns \in BOOLEAN :
          /\ dao' = Commit(dao, [dao EXCEPT !.free = @ - 1, !.hold = g], returns, TRUE)
          /\ sent' = IF Dispatched(TRUE, 0, returns, TRUE)
                     THEN [sent EXCEPT ![g] = Day] ELSE sent
          /\ reply' = IF ~returns THEN "Trap"
                      ELSE IF reply = "Capped" THEN "WindowRetry"
                      ELSE IF reply = "NoCommit1" /\ g = 1 THEN "Retried"
                      ELSE "Sent"

\* The ledger can commit before or after a missed reply. Time is the
\* observer's ordering of effects, never an untrusted peer timestamp.
Pay(g) ==
    /\ g \in Outstanding \ Paid
    /\ ledger' = [ledger EXCEPT !.cash = @ - 1, !.at[g] = Day]
    /\ UNCHANGED <<clock, opening, dao, sent, reply>>

Release == [dao EXCEPT !.free = @ + 1, !.hold = 0, !.unknown = FALSE]
Timeout ==
    /\ dao.hold # 0 /\ ~dao.unknown
    /\ dao' = IF ReleaseOnTimeout THEN Release ELSE [dao EXCEPT !.unknown = TRUE]
    /\ reply' = "Unknown"
    /\ UNCHANGED <<clock, opening, sent, ledger>>

\* Only an authenticated definitive no-commit rules out a later payment.
NoCommit(g) ==
    /\ g = dao.hold /\ g \in Outstanding \ Paid
    /\ dao' = Release
    /\ sent' = [sent EXCEPT ![g] = 0]
    /\ reply' = IF g = 1 THEN "NoCommit1" ELSE "NoCommit2"
    /\ UNCHANGED <<clock, opening, ledger>>

\* An exact receipt is necessary to settle. A callback trap stutters.
Receipt(g) ==
    /\ g = dao.hold /\ g \in Paid
    /\ \E returns \in BOOLEAN :
         /\ dao' = Commit(dao, [dao EXCEPT !.hold = 0, !.unknown = FALSE,
                                          !.at[g] = Day], returns, TRUE)
         /\ reply' = IF ~returns THEN "CallbackTrap"
                     ELSE IF dao.unknown THEN "Recovered" ELSE "Settled"
    /\ UNCHANGED <<clock, opening, sent, ledger>>

Next == Tick \/ Timeout \/
        (\E g \in Grants : Execute(g) \/ Pay(g) \/ NoCommit(g) \/ Receipt(g))
Spec == Init /\ [][Next]_vars

SafeGrants ==
    /\ Outstanding = (IF dao.hold = 0 THEN {} ELSE {dao.hold})
    /\ Recent + Cardinality(Outstanding) <= Cap
    /\ dao.free \in 0..opening
    /\ dao.free + Cardinality(Confirmed) + Cardinality(Outstanding) = opening
    /\ ledger.cash \in 0..opening
    /\ ledger.cash + Cardinality(Paid) = opening
    /\ Confirmed \subseteq Paid /\ Paid \subseteq Adopted
    /\ \A g \in Grants : sent[g] # 0 =>
           g \in Adopted /\ Ready <= sent[g] /\ sent[g] < Expiry
    /\ \A g \in Paid : sent[g] # 0 /\ sent[g] <= ledger.at[g] /\ ledger.at[g] <= Day
    /\ \A g \in Confirmed : ledger.at[g] <= dao.at[g] /\ dao.at[g] <= Day
    \* Check actual ledger effects independently of the DAO's accounting.
    /\ \A d \in 1..Day :
          Count(d <= Prior /\ Prior < d + 7) +
          Cardinality({g \in Paid : d <= ledger.at[g] /\ ledger.at[g] < d + 7}) <= Cap

NeverWindowRetry == reply # "WindowRetry"
NeverLostRetry == ~(reply = "Recovered" /\ (\E g \in Confirmed : ledger.at[g] >= Expiry))
NeverBlocked == ~(reply = "Busy" /\ dao.unknown /\ dao.free > 0 /\ Recent < Cap)
NeverDefiniteRetry == reply # "Retried"
NeverRollback == reply # "Trap"
NeverExpired == reply # "Expired"
NeverShort == reply # "Short"
NeverTooSoon == reply # "TooSoon"
NeverRejected == reply # "Rejected"
=========================================================================
