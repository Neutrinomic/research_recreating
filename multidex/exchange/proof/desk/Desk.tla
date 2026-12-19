-------------------------------- MODULE Desk --------------------------------
EXTENDS Integers
IC == INSTANCE ICRules
Call == INSTANCE ICCall
CONSTANT Fault
VARIABLES page, read, wallet, stale, review, age, phase, lane, sends,
          lock, order, local, note
vars == <<page, read, wallet, stale, review, age, phase, lane, sends,
          lock, order, local, note>>

\* An initial receipt belongs to Alice. A page switch loads a fresh
\* snapshot for Bo or another ledger. Returning gets a fresh epoch too.
Unavailable == -1
Owner(p) == IF p = 1 THEN "bo" ELSE "alice"
Asset(p) == IF p = 2 THEN "B" ELSE "A"
Balance(p) == CASE p = 0 -> 50 [] p = 1 -> 0 [] p = 2 -> 70 [] OTHER -> 47
Card(p, kind, until) == [epoch |-> p, owner |-> Owner(p), asset |-> Asset(p),
                  op |-> kind, key |-> 7 + p, amount |-> 20, fee |-> 1,
                  deadline |-> until]
Pending == phase \in {"sent", "unknown"}
Mine == Pending /\ Owner(page) = review.owner
Usable == ~stale /\ wallet # Unavailable
Fresh == age < 90 /\ age < review.deadline
\* Exchange holds are separate from an external wallet snapshot.
Free == 100 - lock - (IF order THEN 9 ELSE 0) - (IF local THEN 1 ELSE 0)

Init ==
    /\ page = 0 /\ read = "pending" /\ wallet = 50 /\ stale = FALSE
    /\ \E kind \in {"approve", "withdraw"}, until \in {40, 100} :
        review = Card(0, kind, until)
    /\ age = 0 /\ phase = "review" /\ lane = Call!Initial /\ sends = 0
    /\ lock = 0 /\ order = TRUE /\ local = FALSE /\ note = "idle"

\* A ledger read can fail while the exchange snapshot is still good.
\* Do not republish a cached amount or conflate absence with zero.
WalletReply ==
    /\ read = "pending"
    /\ \E ok \in BOOLEAN :
        LET old == page # 0
            next == CASE old /\ Fault # "late" -> wallet
                      [] ok -> 50
                      [] Fault = "zero" -> 0
                      [] Fault = "cache" -> wallet
                      [] OTHER -> Unavailable
        IN /\ wallet' = next
           /\ read' = IF old THEN (IF page = 3 THEN "returned" ELSE "discarded") ELSE IF ok THEN "fresh" ELSE "failed"
    /\ UNCHANGED <<page, stale, review, age, phase, lane, sends, lock, order, local, note>>

Change ==
    /\ page # 3
    /\ page' \in IF page = 0 THEN {1,2} ELSE {3}
    /\ wallet' = Balance(page') /\ stale' = FALSE /\ note' = "idle"
    /\ UNCHANGED <<read, review, age, phase, lane, sends, lock, order, local>>
StaleExchange ==
    /\ phase = "review" /\ ~stale /\ stale' = TRUE
    /\ UNCHANGED <<page, read, wallet, review, age, phase, lane, sends, lock, order, local, note>>
Tick ==
    /\ phase = "review" /\ age = 0 /\ age' \in {40, 90}
    /\ UNCHANGED <<page, read, wallet, stale, review, phase, lane, sends, lock, order, local, note>>

\* A new review can target a different available asset after an outage.
\* The old review cannot be repurposed by changing a selector.
ReviewOther ==
    /\ page = 2 /\ read = "failed" /\ phase = "review"
    /\ review.epoch = 0 /\ review.op = "withdraw" /\ ~stale
    /\ review' = Card(2, "withdraw", review.deadline)
    /\ age' = 0
    /\ UNCHANGED <<page, read, wallet, stale, phase, lane, sends, lock, order, local, note>>

Decide ==
    /\ phase = "review"
    /\ \E confirm \in BOOLEAN :
        LET scoped == page = review.epoch /\ Owner(page) = review.owner
                       /\ Asset(page) = review.asset
            allow == (confirm \/ Fault = "auto") /\ (scoped \/ Fault = "scope")
                     /\ (Fresh \/ Fault = "expired") /\ (~stale \/ Fault = "stale")
                     /\ (wallet # Unavailable \/ Fault = "outage")
            authorized == confirm /\ ((page = 0 /\ review.key = 7)
                                      \/ (page = 2 /\ review.key = 9))
                          /\ age # 90 /\ (age = 0 \/ review.deadline = 100)
                          /\ ~stale /\ wallet >= 0
        IN /\ phase' = IF allow THEN "sent" ELSE "closed"
           /\ lane' = IF allow THEN Call!Perform(lane, IC!Dispatched(TRUE, 0, TRUE, TRUE)) ELSE lane
           /\ sends' = IF allow THEN 1 ELSE 0
           /\ lock' = IF allow /\ review.op = "withdraw" THEN review.amount + review.fee ELSE 0
           /\ note' = CASE allow # authorized -> "badSend"
                        [] ~confirm -> "back"
                        [] ~scoped -> "scope"
                        [] ~Fresh -> "expired"
                        [] stale -> "stale"
                        [] wallet = Unavailable -> "outage"
                        [] OTHER -> "sent"
    /\ UNCHANGED <<page, read, wallet, stale, review, age, order, local>>
Unknown ==
    /\ phase = "sent"
    /\ lane' = Call!Unknown(lane, TRUE) /\ phase' = "unknown"
    /\ note' = "uncertain"
    /\ UNCHANGED <<page, read, wallet, stale, review, age, sends, lock, order, local>>

\* Status reads have no payment or approval side effect. They cannot
\* prove a missed request. The original owner can cancel an open order.
Status ==
    /\ phase = "unknown"
    /\ lock' = IF Fault = "unlock" THEN 0 ELSE lock
    /\ sends' = IF Fault = "resend" THEN sends + 1 ELSE sends
    /\ note' = IF Mine THEN "checking" ELSE "hidden"
    /\ UNCHANGED <<page, read, wallet, stale, review, age, phase, lane, order, local>>
Cancel ==
    /\ phase = "unknown" /\ Mine /\ order /\ note = "checking"
    /\ order' = IC!Commit(order, FALSE, TRUE, TRUE) /\ note' = IF read = "failed" THEN "cancelledDuringOutage" ELSE "cancelled"
    /\ UNCHANGED <<page, read, wallet, stale, review, age, phase, lane, sends, lock, local>>

\* Probe a second request through the caller-wide gate. The fixture
\* does not dispatch a second caller's independent transaction.
Another ==
    /\ phase = "unknown" /\ Usable
    /\ \E kind \in {"approve", "withdraw"} :
        LET blocked == Mine /\ (Fault # "asset" \/ Asset(page) = review.asset)
        IN /\ sends' = IF ~blocked /\ Owner(page) = "alice" THEN sends + 1 ELSE sends
           /\ note' = IF ~blocked THEN "otherOwner" ELSE kind
    /\ UNCHANGED <<page, read, wallet, stale, review, age, phase, lane, lock, order, local>>

\* Ordinary spot entry uses local free units only. This branch isolates
\* the unavailable balance from any other unresolved work.
LocalOrder ==
    /\ page = 0 /\ read = "failed" /\ phase = "closed" /\ ~stale /\ ~local
    /\ Free >= 1 /\ local' = TRUE
    /\ UNCHANGED <<page, read, wallet, stale, review, age, phase, lane, sends, lock, order, note>>

Next == WalletReply \/ Change \/ StaleExchange \/ Tick \/ ReviewOther \/ Decide
        \/ Unknown \/ Status \/ Cancel \/ Another \/ LocalOrder \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

DeskSafety ==
    /\ IF page = 0 /\ read = "failed" THEN wallet = Unavailable ELSE wallet = Balance(page)
    /\ (page = 1 => note \notin {"checking", "cancelled", "cancelledDuringOutage"})
    /\ note # "badSend" /\ sends = (IF Pending THEN 1 ELSE 0)
    /\ lock = (IF Pending /\ review.op = "withdraw" THEN 21 ELSE 0)
    /\ (phase = "sent") = Call!Live(lane)
    /\ lane.late = (phase = "unknown")
    /\ ~order => phase = "unknown" /\ sends = 1
    /\ local => lock = 0 /\ Free = 90
    /\ Pending => /\ review.owner = "alice" /\ review.asset = Asset(review.epoch)
                  /\ review.amount = 20 /\ review.fee = 1

NeverBack == ~(note = "back" /\ sends = 0)
NeverPrincipal == ~(page = 1 /\ note = "scope" /\ wallet = 0)
NeverAsset == ~(page = 2 /\ note = "scope")
NeverEpoch == ~(page = 3 /\ read = "returned" /\ wallet = 47 /\ note = "scope")
NeverStale == ~(note = "stale" /\ sends = 0)
NeverExpiry == ~(note = "expired" /\ age = 90 /\ review.deadline = 100)
NeverEarlier == ~(note = "expired" /\ age = 40 /\ review.deadline = 40)
NeverLocal == ~(wallet = Unavailable /\ local /\ Free = 90 /\ note = "outage")
NeverSwitch == ~(page = 2 /\ review.epoch = 2 /\ read = "failed" /\ lock = 21)
NeverApproval == ~(review.op = "approve" /\ note = "approve" /\ page = 2 /\ sends = 1)
NeverPayment == ~(review.op = "withdraw" /\ note = "withdraw" /\ review.epoch = 0 /\ page = 2 /\ sends = 1)
NeverCancel == ~(page = 0 /\ read = "failed" /\ note = "cancelledDuringOutage" /\ lock = 21 /\ Free = 79)
NeverIndependent == ~(page = 1 /\ note = "otherOwner")
===============================================================================
