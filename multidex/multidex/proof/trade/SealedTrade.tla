-------------------------- MODULE SealedTrade --------------------------
EXTENDS Naturals, Sequences
Rules == INSTANCE TradeRules
R == INSTANCE Rechain
Time == INSTANCE ICClock
IC == INSTANCE ICRules
Ingress == INSTANCE ICIngress

CONSTANT Fault
VARIABLES chain, clock, old, flight, client, note
vars == <<chain, clock, old, flight, client, note>>
O == chain.memory.orders
M == chain.memory.accounts
Phase == O.phase
Submitted == 1
Now == Time!Now(clock, "venue")
Age == Now - Submitted
Sealed == Phase = "sealed"
Active == flight > Submitted
At(s) == Rules!At(s)
Before(s) == At(s) - 1
\* Order age and dispatch use the same order-preserving clock. The
\* timeout guards only compare timestamps, never subtract two durations.
AdvanceAge == [i \in {0, At(1), Before(3), At(3), Before(15)} |->
                CASE i = 0 -> At(1)
                  [] i = At(1) -> Before(3)
                  [] i = Before(3) -> At(3)
                  [] i = At(3) -> Before(15)
                  [] OTHER -> At(15)]

\* The old request was dispatched just before or exactly at submission.
\* A value of 2 in old means its callback has been consumed.
Init ==
    /\ chain = R!Start(Rules!Initial)
    /\ clock = Time!Start({"venue"}, Submitted)
    /\ old \in {0, 1} /\ flight = 0 /\ client = "idle" /\ note = "idle"

Action(op, by, qty, stamp) ==
    [op |-> op, by |-> by, qty |-> qty, stamp |-> stamp,
     age |-> Age, active |-> Active, intent |-> 1, handle |-> 1,
     deadline |-> O.deadline]
Plan(a, ok, trap) == R!Dispatch(chain, Rules!Owners, a, Rules!Reduce, ok, trap)
Keep(before) == before

\* Only one placement key exists. A refused, busy or trapped attempt
\* leaves it available. The ingress reply can be lost after commit.
Submit ==
    /\ Phase = "new"
    /\ \E mode \in {"ordinary", "lost", "busy", "trap", "foreign"}, deadline \in {0, At(3)} :
        LET who == IF mode = "foreign" THEN "seller" ELSE "buyer"
            req == Ingress!Receive(Ingress!Entry(10), Now)
            active == Ingress!Start(req, Now)
            a == [Action("place", who, 0, 0) EXCEPT !.deadline = deadline]
            p == Plan(a, mode # "busy", mode = "trap")
            reply == Ingress!Respond(active, Now,
                      IF mode = "trap" THEN "rejected" ELSE "replied", p.kind)
            observed == IF mode = "lost" THEN Ingress!Forget(reply) ELSE reply
            after == IC!Commit(chain, p.state, mode # "trap", TRUE)
        IN /\ chain' = after
           /\ client' = IF observed.status = "done" THEN "unknown"
                        ELSE IF p.kind = "commit" THEN "known" ELSE "idle"
           /\ note' = IF ~R!Frame(chain, Rules!Owners, a, [p EXCEPT !.state = after])
                         \/ ((mode \in {"ordinary", "lost"}) # (p.kind = "commit"))
                      THEN "badSubmit"
                      ELSE IF p.kind = "refusal" THEN p.reason ELSE p.kind
    /\ UNCHANGED <<clock, old, flight>>

\* The immutable original record identifies the single business key.
\* A client cannot infer success from a network error or a bare retry.
HasReceipt(who, id) ==
    IF Len(chain.history) = 0 THEN FALSE
    ELSE LET first == chain.history[1]
         IN first.op = "place" /\ first.by = who /\ first.intent = id

Retry ==
    /\ Phase # "new"
    /\ LET a == Action("place", "buyer", 0, 0)
           p == Plan(a, TRUE, FALSE)
           confirmed == p.kind = "refusal" /\ p.reason = "duplicate"
                        /\ HasReceipt(a.by, a.intent)
       IN /\ chain' = p.state
          /\ note' = IF ~confirmed \/ p.state # chain THEN "badRetry"
                     ELSE IF client = "unknown" THEN "recovered" ELSE p.reason
          /\ client' = IF confirmed THEN "known" ELSE client
    /\ UNCHANGED <<clock, old, flight>>

Tick ==
    /\ Sealed /\ Age < At(15)
    /\ clock' = Time!Advance(clock, "venue", Submitted + AdvanceAge[Age])
    /\ note' = "tick"
    /\ UNCHANGED <<chain, old, flight, client>>

Fetch ==
    /\ Sealed /\ Age >= At(1) /\ ~Active
    /\ IC!Dispatched(TRUE, 0, TRUE, TRUE)
    /\ flight' = Now
    /\ note' = "fetch"
    /\ UNCHANGED <<chain, clock, old, client>>

\* Expiry is evaluated at the turn that attempts a release. There is
\* no separate timer which promises removal at the user's deadline.
ReleaseAction(path, stamp) ==
    IF O.deadline # 0 /\ (Age > O.deadline \/ (Age = O.deadline /\ Fault # "lateExpiry"))
    THEN Action("expire", "venue", 0, stamp)
    ELSE Action(path, "venue", O.ask, stamp)

\* Monitor the actual post-image. The three-second deadline fixture
\* has a fixed set of eligible ages independent of the router's guard.
ReleaseResult(after) ==
    IF O.deadline # 0 /\ Age \in {At(3), Before(15), At(15)}
    THEN /\ after.memory.orders.phase = "expired"
         /\ after.memory.orders.ask = O.ask
         /\ after.memory.accounts = [M EXCEPT !.held = 0]
    ELSE /\ after.memory.orders.phase = "resting"
         /\ after.memory.orders.filled = O.ask

\* One accepted price is always 100. A callback can trap, consuming
\* the lane without committing the proposed fill. Time can still pass.
Callback(early, trap) ==
    /\ Phase # "new" /\ (IF early THEN old # 2 ELSE Active)
    /\ LET stamp == IF early THEN old ELSE flight
           allow == stamp > Submitted \/ (Fault = "equal" /\ stamp = Submitted)
           execute == allow /\ Sealed
           a == ReleaseAction("fresh", stamp)
           candidate == IF execute THEN Plan(a, TRUE, FALSE).state ELSE chain
           after == IC!HandleResponse(chain, candidate, Keep, TRUE,
                                      ~trap \/ Fault = "trapWrite", TRUE)
       IN /\ chain' = after
          /\ note' = IF (trap \/ stamp <= Submitted \/ ~Sealed) /\ after # chain THEN "badFrame"
                     ELSE IF ~trap /\ execute /\ ~ReleaseResult(after) THEN "badRelease"
                     ELSE IF trap /\ execute THEN "rollback" ELSE IF ~Sealed THEN "late"
                     ELSE IF execute THEN "fresh" ELSE IF stamp = Submitted THEN "equal" ELSE "old"
    /\ old' = IF early THEN 2 ELSE old
    /\ flight' = IF early THEN flight ELSE 0
    /\ UNCHANGED <<clock, client>>

\* No AMM in this fixture. The remaining user ask at 100 crosses
\* min(101, 100 * 1.02). The timeout competes with the fresh callback.
Fallback ==
    /\ Sealed /\ Age >= At(15) /\ Fault # "stall"
    /\ LET after == Plan(ReleaseAction("fallback", 0), TRUE, FALSE).state
       IN /\ chain' = after
          /\ note' = IF ReleaseResult(after) THEN "fallback" ELSE "badRelease"
    /\ UNCHANGED <<clock, flight, old, client>>

PullAsk ==
    /\ Sealed /\ O.ask = 1
    \* A maker withdrawal needs no buyer clock or fetch metadata.
    /\ LET a == [Action("pull", "seller", 0, 0) EXCEPT !.age = 0, !.active = FALSE]
       IN chain' = Plan(a, TRUE, FALSE).state
    /\ note' = "pulled"
    /\ UNCHANGED <<clock, flight, old, client>>

\* The oracle uses the external request, the actual flight lane and a
\* table of eligible ages. It does not consult the routed action, the
\* reducer's refusal reason or the order's stored alias.
MayCancel(who, id) ==
    /\ who = "buyer"
    /\ \/ Phase = "resting" /\ id \in {1, 2}
       \/ Sealed /\ id = 1 /\
           (Age = At(15) \/ (Age \in {At(3), Before(15)} /\ flight = 0))

CancelResult(who, id, request, kind, after) ==
    IF MayCancel(who, id)
    THEN /\ kind = "commit"
         /\ after = [chain EXCEPT !.history = Append(@, request),
                        !.memory.orders.phase = "cancelled",
                        !.memory.orders.open = 0,
                        !.memory.orders.cancelled = IF Sealed THEN 2 ELSE O.open,
                        !.memory.accounts.held = 0]
    ELSE kind = "refusal" /\ after = chain

CancelHandle(who, id) ==
    /\ Phase # "new"
    /\ LET request == [Action("cancel", who, 0, 0) EXCEPT !.handle = id]
           a == CASE Fault = "alias" /\ id = 3 -> [request EXCEPT !.handle = 1]
                  [] Fault = "ignoreFlight" /\ Sealed /\ Age < At(15) ->
                       [request EXCEPT !.active = FALSE]
                  [] OTHER -> request
           p == Plan(a, TRUE, FALSE)
           refund == Fault = "refund" /\ p.kind = "commit" /\ O.filled = 1
           after == CASE refund -> [p.state EXCEPT !.memory.accounts.buyer = @ + Rules!Hold]
                      [] Fault = "refusalWrite" /\ p.kind = "refusal" ->
                           [p.state EXCEPT !.memory.accounts.held = 0]
                      [] OTHER -> p.state
       IN /\ chain' = after
          /\ note' = IF ~CancelResult(who, id, request, p.kind, after) THEN "badCancel"
                     ELSE IF p.kind = "commit" THEN "cancelled"
                     ELSE IF p.reason = "missing" /\ id = 2 THEN "futureHandle"
                     ELSE IF p.reason = "locked" /\ Age >= At(3) /\ Active
                          THEN "flightLock" ELSE p.reason
    /\ UNCHANGED <<clock, flight, old, client>>

Cancel(who) == \E id \in {1, 2, 3} : CancelHandle(who, id)

Next ==
    \/ Submit \/ Retry \/ Tick \/ Fetch \/ Fallback \/ PullAsk
    \/ \E early, trap \in BOOLEAN : Callback(early, trap)
    \/ \E who \in {"buyer", "seller"} : Cancel(who)
    \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
FairSpec == Spec /\ WF_vars(Tick) /\ WF_vars(Fallback)

\* Assertions use fixed, independently computed amounts for this trade.
ExactTrade ==
    /\ O.filled \in 0..1 /\ O.ask + O.pulled + O.filled = 1
    /\ O.open \in 0..2 /\ O.cancelled \in 0..2
    /\ O.expired = (IF Phase = "expired" THEN 2 ELSE 0)
    /\ O.open + O.cancelled + O.filled + O.expired + (IF Sealed THEN 2 ELSE 0)
       = (IF Phase = "new" THEN 0 ELSE 2)
    /\ (O.open > 0) = (Phase = "resting")
    /\ (O.cancelled > 0) = (Phase = "cancelled")
    /\ M.held = (IF Sealed THEN 202202 ELSE 0) /\ M.held <= M.buyer
    /\ M.buyerSOL = O.filled /\ M.sellerSOL + M.buyerSOL = 1
    /\ M.buyer + M.seller + M.vault + M.treasury = 250000
    /\ <<M.buyer, M.seller, M.vault, M.treasury>>
       = (IF O.filled = 1 THEN <<149900, 99950, 75, 75>> ELSE <<250000, 0, 0, 0>>)
    /\ chain.memory.other = 7 /\ Len(chain.history) <= 4
    /\ (Phase # "new") = HasReceipt("buyer", 1)
    /\ ~HasReceipt("seller", 1)
    /\ (note = "recovered" => client = "known" /\ HasReceipt("buyer", 1))
    /\ R!Replays(Rules!Initial, Rules!Owners, Rules!Reduce, chain)

ReleasePolicy ==
    /\ note \notin {"badSubmit", "badRetry", "badFrame", "badRelease", "badCancel"}
    /\ (Phase # "new" => O.deadline = chain.history[1].deadline)
    /\ (O.via = "fresh" => Submitted < O.stamp /\ O.stamp <= Submitted + O.age)
    /\ (O.via = "fallback" => O.age >= At(15))
    /\ (O.via = "none") = (O.releaseId = 0)
    /\ (O.via # "none" => O.releaseId = 2 /\ (O.deadline = 0 \/ O.age < At(3)))
    /\ (Phase = "expired" => O.deadline = At(3) /\ O.age >= At(3) /\ O.filled = 0)
    /\ \A i \in DOMAIN chain.history :
        LET a == chain.history[i]
        IN /\ (a.op \in {"place", "cancel"} => a.by = "buyer")
           /\ (a.op = "cancel" => a.handle = 1 \/ (a.handle = 2 /\ O.releaseId = 2))
           /\ (a.op = "cancel" /\ O.releaseId = 0 =>
                   a.age >= At(3) /\ (~a.active \/ a.age >= At(15)))

LeavesSeal == Sealed ~> (Phase \in {"resting", "cancelled", "expired"})

NeverPartialCancel == ~(Phase = "cancelled" /\ O.filled = 1 /\ O.via = "fresh" /\ note = "closed")
NeverLostRecovery == ~(Phase = "resting" /\ O.filled = 1 /\ note = "recovered")
NeverRetry == ~(Phase = "cancelled" /\ O.filled = 1 /\ note = "duplicate")
NeverMakerExit == ~(Phase = "cancelled" /\ O.cancelled = 2 /\ O.pulled = 1 /\ O.releaseId = 2)
NeverBusy == ~(Phase = "new" /\ note = "busy")
NeverStagedCancel == ~(O.cancelled = 2 /\ O.releaseId = 0 /\ Age = At(3))
NeverRefused == ~(Sealed /\ note = "foreign")
NeverLocked == ~(Sealed /\ note = "flightLock" /\ Age = At(3) /\ Active)
NeverBeforeLock == ~(Sealed /\ note = "locked" /\ Age = Before(3) /\ ~Active)
NeverBeforeTimeout == ~(Sealed /\ note = "flightLock" /\ Age = Before(15) /\ Active)
NeverTimeoutCancel == ~(O.cancelled = 2 /\ O.releaseId = 0 /\ Age = At(15) /\ Active)
CancelledVia(id) ==
    IF Phase # "cancelled" THEN FALSE
    ELSE O.filled = 1 /\ O.releaseId = 2 /\ chain.history[Len(chain.history)].handle = id
NeverOriginalCancel == ~CancelledVia(1)
NeverReleasedCancel == ~CancelledVia(2)
NeverUnknownHandle == ~(Phase = "resting" /\ note = "missing" /\ O.filled = 1)
NeverEarlyHandle == ~(Sealed /\ note = "futureHandle" /\ Age = At(3) /\ ~Active)
NeverForeignResting == ~(Phase = "resting" /\ note = "foreign" /\ O.filled = 1)
NeverDeadline == ~(Phase = "expired" /\ O.age = At(3) /\ O.ask = 1 /\ M.held = 0)
NeverTimeoutExpiry == ~(Phase = "expired" /\ note = "fallback" /\ O.ask = 1)
NeverBeforeDeadline == ~(O.deadline = At(3) /\ O.age = Before(3) /\ O.filled = 1)
NeverEqual == ~(note = "equal" /\ Sealed /\ M.held = 202202)
NeverOld == ~(note = "old" /\ Sealed)
NeverFallback == ~(O.via = "fallback" /\ O.filled = 1)
NeverRollback == ~(Sealed /\ note = "rollback" /\ ~Active /\ Age > 0)
=========================================================================
