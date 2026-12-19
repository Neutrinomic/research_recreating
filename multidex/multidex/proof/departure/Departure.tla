------------------------------ MODULE Departure ------------------------------
EXTENDS Naturals, Sequences
Time == INSTANCE ICClock
IC == INSTANCE ICRules
Ingress == INSTANCE ICIngress
R == INSTANCE Rechain

CONSTANT Fault
VARIABLES chain, clock, flight, armed, request, view, reboot, lockedAtThree
vars == <<chain, clock, flight, armed, request, view, reboot, lockedAtThree>>
Now == Time!Now(clock, "venue")
O == chain.memory.order
W == chain.memory.accounts
Open == O.phase \in {"sealed", "resting"}
Online == view # "private"
Pending == request \in {"lost", "away", "back"}

\* One standing cancellation instruction committed with the original bid.
\* Quote units are 0.00001 ICPUSD so a later maker fill at 101 is exact.
Unit == 100000
Hold == 202 * Unit + (202 * Unit * 10) \div 10000
Owners == <<"order", "accounts">>
Initial ==
    [order |-> [phase |-> "sealed", until |-> 5, filled |-> 0, closed |-> 0],
     accounts |-> [buyer |-> 250 * Unit, buyerSOL |-> 0, held |-> Hold,
                   seller |-> 0, sellerSOL |-> 2, vault |-> 0, treasury |-> 0,
                   releases |-> 0]]
Init ==
    /\ chain = R!Start(Initial) /\ clock = Time!Start({"venue"}, 0)
    /\ flight = "idle" /\ armed = TRUE /\ reboot = "no"
    /\ request = "new" /\ view = "sealed" /\ lockedAtThree = FALSE

Book(o, a) ==
    IF o.phase \notin {"sealed", "resting"} THEN R!Refuse("closed")
    ELSE CASE a.op = "cancel" /\ o.phase = "sealed" /\ (a.at < 3 \/ a.busy) ->
                    R!Refuse("locked")
           [] a.op \in {"cancel", "expire"} ->
                    R!Accept([o EXCEPT !.phase = IF a.op = "cancel" THEN "cancelled" ELSE "expired",
                                       !.closed = 2 - o.filled])
           [] OTHER -> R!Accept([o EXCEPT !.filled = @ + 1,
                                 !.phase = IF o.filled = 0 THEN "resting" ELSE "filled"])

Ledger(w, a) ==
    LET cleared == [w EXCEPT !.held = 0, !.releases = IF w.held > 0 THEN @ + 1 ELSE @]
        first == a.op = "release"
        gross == (IF first THEN 100 ELSE 101) * Unit
        buyerFee == (gross * (IF first THEN 10 ELSE 5)) \div 10000
        sellerFee == (gross * (IF first THEN 5 ELSE 10)) \div 10000
        lp == (buyerFee + sellerFee) \div 2
    IN IF a.op \in {"cancel", "expire"} THEN
           R!Accept(IF Fault = "refund" /\ w.buyerSOL = 1
                    THEN [cleared EXCEPT !.buyer = @ + Hold] ELSE cleared)
       ELSE IF w.buyer < gross + buyerFee \/ w.sellerSOL = 0 THEN R!Refuse("funds")
       ELSE R!Accept([cleared EXCEPT !.buyer = @ - gross - buyerFee, !.buyerSOL = @ + 1,
                                     !.seller = @ + gross - sellerFee, !.sellerSOL = @ - 1,
                                     !.vault = @ + lp, !.treasury = @ + buyerFee + sellerFee - lp])
Reduce(owner, old, a) == IF owner = "order" THEN Book(old, a) ELSE Ledger(old, a)
Dispatch(c, a) == R!Dispatch(c, Owners, a, Reduce, TRUE, FALSE)
\* Expiry is enforced by any execution path, even if the timer is late.
Attempt(kind) ==
    LET due == ~Time!Live(clock, "venue", O.until)
        expire == due /\ (Fault # "lateFill" \/ kind \notin {"release", "take"})
        a == [op |-> IF expire THEN "expire" ELSE kind,
              at |-> Now, busy |-> flight = "sent"]
    IN Dispatch(chain, a)

Tick ==
    /\ Now < 15
    /\ LET t == CASE Now = 0 -> 1 [] Now = 1 -> 3 [] Now = 3 -> 4
                  [] Now = 4 -> 5 [] OTHER -> 15
       IN clock' = Time!Advance(clock, "venue", t)
    /\ UNCHANGED <<chain, flight, armed, request, view, reboot, lockedAtThree>>
Fetch ==
    /\ Now = 1 /\ flight = "idle" /\ O.phase = "sealed"
    /\ IC!Dispatched(TRUE, 0, TRUE, TRUE) /\ flight' = "sent"
    /\ UNCHANGED <<chain, clock, armed, request, view, reboot, lockedAtThree>>
Callback ==
    /\ flight = "sent"
    /\ chain' = IF O.phase = "sealed" THEN Attempt("release").state ELSE chain
    /\ flight' = IF ~Open THEN "late"
                  ELSE IF ~Online /\ Now < 5 THEN "offline" ELSE "returned"
    /\ UNCHANGED <<clock, armed, request, view, reboot, lockedAtThree>>
TakeRemainder ==
    /\ O.phase = "resting" /\ chain' = Attempt("take").state
    /\ UNCHANGED <<clock, flight, armed, request, view, reboot, lockedAtThree>>
Fallback ==
    /\ Now = 15 /\ O.phase = "sealed" /\ chain' = Attempt("release").state
    /\ UNCHANGED <<clock, flight, armed, request, view, reboot, lockedAtThree>>
Serve ==
    /\ armed /\ Now >= O.until /\ Fault # "stall"
    /\ armed' = FALSE
    /\ chain' = IF Fault = "skip" /\ flight = "sent" THEN chain ELSE Attempt("expire").state
    /\ UNCHANGED <<clock, flight, request, view, reboot, lockedAtThree>>

\* One authenticated manual request may lose either a success or a refusal.
\* The task can be unresolved for the client after server processing ends.
Cancel ==
    /\ Online /\ request = "new" /\ Open /\ Now < O.until
    /\ \E lose \in BOOLEAN :
        LET d == Attempt("cancel")
            entry == Ingress!Start(Ingress!Receive(Ingress!Entry(15), Now), Now)
            reply == Ingress!Respond(entry, Now, "replied", d.kind)
            seen == IF lose THEN Ingress!Forget(reply) ELSE reply
        IN /\ chain' = IF d.kind = "refusal" /\ Fault = "touch" /\ Now > 0
                       THEN [chain EXCEPT !.memory.order.until = Now + 5] ELSE d.state
           /\ request' = IF seen.status = "done" THEN "lost" ELSE "known"
           /\ view' = IF request' = "lost" THEN "pending" ELSE d.state.memory.order.phase
    /\ lockedAtThree' = (Now = 3 /\ flight = "sent" /\ O.phase = "sealed")
    /\ UNCHANGED <<clock, flight, armed, reboot>>
\* The stale version was read at submission. It cannot resolve a cancellation.
StalePoll ==
    /\ Online /\ Pending
    /\ view' = IF Fault = "stale" THEN "sealed" ELSE view
    /\ UNCHANGED <<chain, clock, flight, armed, request, reboot, lockedAtThree>>
\* An authoritative lookup after processing retrieves the current receipt.
\* It must not reissue the old command, even after a locked refusal.
Reconcile ==
    /\ Online /\ Pending
    /\ chain' = IF Fault = "retry" /\ lockedAtThree /\ Now < 5
                THEN Attempt("cancel").state ELSE chain
    /\ view' = chain'.memory.order.phase
    /\ request' = IF request = "back" THEN "resumed"
                  ELSE IF O.phase = "resting" THEN "afterFill" ELSE "checked"
    /\ UNCHANGED <<clock, flight, armed, reboot, lockedAtThree>>
Poll ==
    /\ Online /\ ~Pending /\ view' = O.phase
    /\ UNCHANGED <<chain, clock, flight, armed, request, reboot, lockedAtThree>>
Logout ==
    /\ Online /\ view' = "private"
    /\ request' = IF Pending THEN "away" ELSE request
    /\ UNCHANGED <<chain, clock, flight, armed, reboot, lockedAtThree>>
Return ==
    /\ ~Online /\ view' = IF Pending THEN "pending" ELSE "check"
    /\ request' = IF Pending THEN "back" ELSE request
    /\ UNCHANGED <<chain, clock, flight, armed, reboot, lockedAtThree>>
RECURSIVE Rebuild(_)
Rebuild(n) ==
    IF n = 0 THEN R!Start(Initial) ELSE Dispatch(Rebuild(n-1), chain.history[n]).state
Restart ==
    /\ reboot = "no" /\ chain' = Rebuild(Len(chain.history))
    /\ reboot' = IF Pending THEN "uncertain" ELSE "other"
    /\ UNCHANGED <<clock, flight, armed, request, view, lockedAtThree>>

Next == Tick \/ Fetch \/ Callback \/ TakeRemainder \/ Fallback \/ Serve
        \/ Cancel \/ StalePoll \/ Reconcile \/ Poll \/ Logout \/ Return \/ Restart
Spec == Init /\ [][Next]_vars
FairSpec == Spec /\ WF_vars(Tick) /\ WF_vars(Serve)
ExitProgress == Open ~> ~Open

\* Independent literal balances after zero, one or two settled lots.
ExitSafety ==
    /\ O.until = 5 /\ (~armed => ~Open)
    /\ O.filled \in 0..2
    /\ O.phase = "sealed" <=> (O.filled = 0 /\ Open)
    /\ O.phase = "resting" <=> (O.filled = 1 /\ Open)
    /\ O.phase = "filled" <=> O.filled = 2
    /\ O.closed = IF Open THEN 0 ELSE 2 - O.filled
    /\ W.held = IF O.phase = "sealed" THEN 20220200 ELSE 0
    /\ W.releases = IF O.phase = "sealed" THEN 0 ELSE 1
    /\ W.buyerSOL = O.filled /\ W.sellerSOL + W.buyerSOL = 2
    /\ <<W.buyer, W.seller, W.vault, W.treasury>> =
       CASE O.filled = 0 -> <<25000000, 0, 0, 0>>
         [] O.filled = 1 -> <<14990000, 9995000, 7500, 7500>>
         [] OTHER -> <<4884950, 20084900, 15075, 15075>>
    /\ W.buyer + W.seller + W.vault + W.treasury = 25000000
    /\ Len(chain.history) = O.filled + (IF O.closed > 0 THEN 1 ELSE 0)
    /\ \A i \in DOMAIN chain.history :
        LET a == chain.history[i]
        IN /\ (a.op = "expire") = (a.at \in {5,15})
           /\ (a.op = "cancel" /\ i = 1 => a.at \in {3,4} /\ ~a.busy)
           /\ (a.op = "release" => i = 1 /\ a.busy /\ a.at \in {1,3,4})
           /\ (a.op = "take" => i = 2 /\ a.at \in {1,3,4})
    /\ (lockedAtThree => O.phase # "cancelled")
    /\ (Online => Pending = (view = "pending"))
    /\ (view \in {"cancelled","filled","expired"} => view = O.phase)
    /\ R!Replays(Initial, Owners, Reduce, chain)

NeverLockedExpiry == ~(Now = 5 /\ flight = "sent" /\ ~armed /\ O.phase = "expired" /\ O.closed = 2)
NeverDelayed == ~(Now = 15 /\ armed /\ flight = "sent" /\ O.phase = "expired" /\ O.closed = 2
                   /\ chain.history[1].at = 15)
NeverLate == ~(flight = "late" /\ O.phase = "expired" /\ O.closed = 2 /\ ~armed)
NeverBoundary == ~(Now = 5 /\ flight = "returned" /\ O.phase = "expired" /\ armed /\ O.closed = 2)
NeverOfflineFill == ~(flight = "offline" /\ ~Online /\ O.phase = "resting" /\ O.filled = 1)
NeverRestingExpiry == ~(Now = 5 /\ O.phase = "expired" /\ O.closed = 1 /\ armed)
NeverFilled == ~(O.phase = "filled" /\ view = "filled")
NeverManual == ~(Now = 3 /\ flight = "idle" /\ O.phase = "cancelled" /\ O.closed = 2)
NeverRacedFill == ~(lockedAtThree /\ request = "afterFill" /\ view = "resting"
                     /\ Now = 4 /\ O.filled = 1 /\ chain.history[1].at = 4)
NeverUnknown == ~(O.phase = "cancelled" /\ O.filled = 1 /\ view = "pending")
NeverRecovered == ~(O.phase = "cancelled" /\ O.filled = 1 /\ view = "cancelled"
                     /\ reboot = "uncertain" /\ request = "resumed")
NeverRefused == ~(Now = 3 /\ lockedAtThree /\ request = "lost" /\ view = "pending" /\ flight = "sent"
                   /\ O.phase = "sealed" /\ W.held = 20220200)
=============================================================================
