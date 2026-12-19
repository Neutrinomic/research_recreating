--------------------------- MODULE Entitlement ---------------------------
EXTENDS Naturals, Sequences, ICRules
CONSTANT RefundAtCurrentPrice

\* J15/J16, A7. One authenticated creator and one prepaid manager wallet.
\* The factory keeps a decision per immutable command. Only the manager
\* can issue or retire the right. Installation is abstracted as Consume.
Methods == {"Issue", "Return"}
Command(k, amount) ==
    [owner |-> "Ada", pair |-> "A_B_3000", issueId |-> 7, price |-> amount,
     method |-> k, requestId |-> IF k = "Issue" THEN 7 ELSE 8]
Waiting(k) == IF k = "Issue" THEN "Issuing" ELSE "Returning"
Empty == [k \in Methods |-> <<>>]
VARIABLES wallet, calls, factory, enabled, price, callback, replayed
vars == <<wallet, calls, factory, enabled, price, callback, replayed>>

Init ==
    /\ wallet = [phase |-> "New", free |-> 8, original |-> 0, credited |-> 0]
    /\ calls = Empty /\ factory = [right |-> "Absent", receipts |-> Empty]
    /\ enabled = TRUE /\ price = 3
    /\ callback = [k \in Methods |-> "Pending"] /\ replayed = FALSE

\* Debit and dispatch share one local commit. The price is captured once.
Begin(k) ==
    /\ wallet.phase = (IF k = "Issue" THEN "New" ELSE "Ready")
    /\ LET next == IF k = "Issue"
                   THEN [wallet EXCEPT !.phase = "Issuing", !.original = price, !.free = @ - price]
                   ELSE [wallet EXCEPT !.phase = "Returning"]
       IN \E ok \in BOOLEAN :
          /\ wallet' = Commit(wallet, next, ok, TRUE)
          /\ calls' = IF Dispatched(TRUE, 0, ok, TRUE)
                      THEN [calls EXCEPT ![k] = <<Command(k, next.original)>>] ELSE calls
    /\ UNCHANGED <<factory, enabled, price, callback, replayed>>

Disable ==
    /\ enabled /\ enabled' = FALSE
    /\ UNCHANGED <<wallet, calls, factory, price, callback, replayed>>
Reprice ==
    /\ price = 3 /\ wallet.phase = "Ready" /\ price' = 5
    /\ UNCHANGED <<wallet, calls, factory, enabled, callback, replayed>>

\* Factory turns can race with a price change, disabled creation or use
\* of the right. A repeated command reads its original durable receipt.
Recorded(k) == Len(factory.receipts[k]) = 1
Decide(k) ==
    /\ Len(calls[k]) = 1 /\ ~Recorded(k)
    /\ LET result == IF k = "Issue" THEN (IF enabled THEN "Issued" ELSE "Refused")
                     ELSE (IF factory.right = "Issued" THEN "Returned" ELSE "Spent")
           receipt == [request |-> calls[k][1], result |-> result]
       IN factory' = [factory EXCEPT !.right = result, !.receipts[k] = <<receipt>>]
    /\ UNCHANGED <<wallet, calls, enabled, price, callback, replayed>>
Consume ==
    /\ enabled /\ factory.right = "Issued"
    /\ factory' = [factory EXCEPT !.right = "Spent"]
    /\ UNCHANGED <<wallet, calls, enabled, price, callback, replayed>>

\* A callback and a later lookup run the same settlement rule. A stale
\* receipt cannot pay again or roll the wallet back to a previous phase.
Apply(r) ==
    LET k == r.request.method
        credit == CASE r.result = "Refused" -> wallet.original
                    [] r.result = "Returned" -> IF RefundAtCurrentPrice THEN price ELSE wallet.original
                    [] OTHER -> 0
    IN IF wallet.phase = Waiting(k) /\ r.request = Command(k, wallet.original)
       THEN [wallet EXCEPT !.phase = IF r.result = "Issued" THEN "Ready" ELSE r.result,
                           !.free = @ + credit, !.credited = @ + credit]
       ELSE wallet
Keep(old) == old
Response(k) ==
    /\ Recorded(k) /\ callback[k] = "Pending"
    /\ \E how \in {"Reply", "Lost", "Trap"} :
        /\ wallet' = HandleResponse(wallet, Apply(factory.receipts[k][1]), Keep,
                                     how # "Lost", how = "Reply", TRUE)
        /\ callback' = [callback EXCEPT ![k] = how]
    /\ UNCHANGED <<calls, factory, enabled, price, replayed>>
Observe(k) ==
    /\ Recorded(k) /\ callback[k] # "Pending"
    /\ wallet' = Apply(factory.receipts[k][1])
    /\ replayed' = (replayed \/ (k = "Return" /\ wallet.phase = "Returned"))
    /\ UNCHANGED <<calls, factory, enabled, price, callback>>

Next == Disable \/ Reprice \/ Consume \/ UNCHANGED vars
        \/ (\E k \in Methods : Begin(k) \/ Decide(k) \/ Response(k) \/ Observe(k))
Spec == Init /\ [][Next]_vars

\* Compare manager credit to factory truth. Until a matching refusal or
\* return reaches the manager, the entire original debit stays unavailable.
SafeEntitlement ==
    /\ wallet.original = (IF Len(calls["Issue"]) = 1 THEN 3 ELSE 0)
    /\ wallet.free + wallet.original = 8 + wallet.credited
    /\ wallet.credited = (IF wallet.phase \in {"Refused", "Returned"} THEN 3 ELSE 0)
    /\ (wallet.phase = "Refused" => factory.right = "Refused" /\ Recorded("Issue"))
    /\ (wallet.phase = "Returned" => factory.right = "Returned" /\ Recorded("Return"))
    /\ (wallet.phase = "Spent" => factory.right = "Spent" /\ Recorded("Return"))
    /\ (wallet.phase = "Ready" => factory.right \in {"Issued", "Spent"})
    /\ (factory.right \in {"Issued", "Spent"} => wallet.free = 5)
    /\ \A k \in Methods : Recorded(k) =>
        /\ calls[k] = <<Command(k, 3)>>
        /\ factory.receipts[k][1].request = calls[k][1]

NeverIssueRecovered == ~(callback["Issue"] = "Lost" /\ wallet.phase = "Ready")
NeverRefusalRecovered == ~(callback["Issue"] = "Trap" /\ wallet.phase = "Refused" /\ wallet.free = 8)
NeverReturnPending == ~(callback["Return"] = "Lost" /\ factory.right = "Returned" /\ wallet.free = 5)
NeverOriginalRefund == ~(price = 5 /\ ~enabled /\ callback["Return"] = "Lost"
                         /\ wallet.phase = "Returned" /\ replayed /\ wallet.free = 8)
NeverSpent == ~(callback["Return"] = "Trap" /\ wallet.phase = "Spent" /\ wallet.free = 5)
=============================================================================
