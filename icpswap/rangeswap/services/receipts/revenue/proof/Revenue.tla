----------------------------- MODULE Revenue -----------------------------
EXTENDS Integers, FiniteSets, ICRules
CONSTANT Fault
VARIABLES run, s
vars == <<run, s>>
Fee == 3
Free == 16
Right == 12
Earned == 60
Liabilities == Free + Right
Vault == Liabilities + Earned
Receiver == Earned - Fee
Net == Receiver - Fee
Amount(i) == IF i = 1 THEN Earned ELSE Receiver
Height(i) == IF run = "Zero" /\ i = 1 THEN 0 ELSE 10*i-5

\* The IDs deliberately collide. The two signers, canisters, methods and
\* transfer memos differ even on the same ledger. A check never pays again.
Leg(i) == IF i = 1
    THEN [id |-> 1, peer |-> "Registry", role |-> "Governance",
          check |-> "reconcile_surplus", memo |-> "rsxtre01", to |-> "Receiver"]
    ELSE [id |-> 1, peer |-> "Receiver", role |-> "Controller",
          check |-> "confirm_transfer", memo |-> "rsx-fee-action-1", to |-> "Governance"]

Denied == {"Earned", "Backing", "Busy", "Authority", "Stale", "Fee"}
Invalid == {"Network", "Ledger", "Archive", "Tip", "Memo", "Terms", "Scope",
            "Destination", "TransferTime", "Allowance", "Method", "Action", "Direction"}
Races == {"Decline", "Role", "Policy", "Conflict", "Hint", "Added"}
Scenarios == Denied \cup Invalid \cup Races \cup
    {"Delivered", "Zero", "Unknown", "Refused", "Trap", "NoDispatch", "Replay",
     "LostBefore", "LostAfter", "WrongBlock", "Unreadable", "Absent", "Ambiguous",
     "Retained", "ExpiredLog", "Unpaid", "TreasuryMiss", "NoEvidence", "Overlap"}
\* In Backing only 59 is physically available, despite 60 still earned.
Balance == CASE run = "Backing" -> Vault - 1
              [] run = "Earned" -> Vault + 1
              [] OTHER -> Vault
Requested == IF run = "Earned" THEN Earned + 1 ELSE Earned
Unpaid == IF run = "Unpaid" THEN Earned - 1 ELSE Earned
Allowed == Requested <= Unpaid /\ Balance >= Liabilities + Requested /\
           run \notin {"Busy","Authority","Stale","Fee"}
Bad(op) == Fault = op /\ run = op
StopAt(i) == IF run \in {"TreasuryMiss","NoEvidence","Zero","Unknown"} THEN i = 1 ELSE i = 2
Older(i) == IF StopAt(i) /\ run = "Retained" THEN {1} ELSE {}
Fresh(i) == CASE ~StopAt(i) -> {Height(i)}
              [] run \in {"Absent","NoEvidence","Unknown"} -> {}
              [] run = "Ambiguous" -> {Height(i),Height(i)+1}
              [] OTHER -> {Height(i)}
Matches(i) == Older(i) \cup Fresh(i)
\* The observed candidate is validated before any block is offered. Each
\* variation changes a single item, including the scope for a same-ID row.
Expected(i) == [network |-> "Local", ledger |-> "Manager", command |-> Leg(i),
                gross |-> Amount(i), charge |-> Fee, sent |-> 100+i,
                kind |-> "Transfer", source |-> (Leg(i)).peer]
Observed(i) ==
    LET q == Expected(i) IN
    CASE ~StopAt(i) -> q
      [] run = "Ledger" -> [q EXCEPT !.ledger = "Other"]
      [] run = "Network" -> [q EXCEPT !.network = "Other"]
      [] run = "Memo" -> [q EXCEPT !.command.memo = Leg(3-i).memo]
      [] run = "Scope" -> [q EXCEPT !.command = Leg(3-i)]
      [] run = "Destination" -> [q EXCEPT !.command.to = "Other"]
      [] run = "TransferTime" -> [q EXCEPT !.sent = @+1]
      [] run = "Terms" -> [q EXCEPT !.charge = @+1, !.gross = @+1]
      [] run = "Allowance" -> [q EXCEPT !.kind = "Approval"]
      [] run = "Method" -> [q EXCEPT !.command.check = Leg(3-i).check]
      [] run = "Action" -> [q EXCEPT !.command.id = @+1]
      [] run = "Direction" -> [q EXCEPT !.source = Leg(i).to]
      [] OTHER -> q
Evidence(i) == Observed(i) = Expected(i) /\ ~(StopAt(i) /\ run \in {"Archive","Tip"})
Empty == [status |-> "None", calls |-> 0, spent |-> 0, arrived |-> 0,
          seen |-> {}, scanned |-> FALSE, hint |-> -1, approved |-> FALSE,
          checks |-> 0, applied |-> 0, block |-> -1, reply |-> FALSE,
          observed |-> -1, confirmed |-> FALSE]
Init ==
    /\ run \in Scenarios
    /\ s = [pc |-> "Admit", i |-> 1, legs |-> <<Empty, Empty>>,
            free |-> Free, escrow |-> Right, burn |-> 0]
Here == s.legs[s.i]
Case(op) == StopAt(s.i) /\ run = op
Move(record) == s' = record /\ UNCHANGED run
Stop == Move([s EXCEPT !.pc = "Halt"])
Update(record, next) == Move([s EXCEPT !.legs[s.i] = record, !.pc = next])

Admit ==
    /\ s.pc = "Admit"
    /\ IF s.i = 1 /\ ~Allowed /\ Fault # run THEN Stop
       ELSE IF Case("Refused") THEN Update([Here EXCEPT !.status = "Refused"], "Halt")
       ELSE IF Dispatched(TRUE,0,~Case("NoDispatch"),TRUE) \/ Bad("NoDispatch")
            THEN Update([Here EXCEPT !.status = "Pending", !.calls = 1], "Ledger")
            ELSE Stop

\* A ledger debit survives rollback of the calling canister's callback.
\* Model no reply or a trap; only later positive evidence closes a hold.
Keep(v) == v
Ledger ==
    /\ s.pc = "Ledger"
    /\ LET callback == HandleResponse("Pending","Paid",Keep,Case("Trap"),FALSE,FALSE)
           moved == ~(Case("Unknown") \/ Case("Absent") \/ Case("NoEvidence"))
           debit == IF moved /\ ~(Case("Trap") /\ Fault = "Rewind") THEN Amount(s.i) ELSE 0
       IN Update([Here EXCEPT !.status = callback, !.spent = debit,
                !.arrived = IF moved THEN Amount(s.i)-Fee ELSE 0], "Reconnect")

Reconnect ==
    /\ s.pc = "Reconnect"
    /\ Update([Here EXCEPT !.calls = IF Fault = "Retry" THEN @+1 ELSE @,
                         !.status = IF Fault = "Release" THEN "Refused" ELSE @], "Scan")
Scan ==
    /\ s.pc = "Scan"
    /\ IF ~Evidence(s.i) /\ Fault # run THEN Stop
       ELSE LET seen == Fresh(s.i) \cup (IF Bad("Retained") THEN {} ELSE Older(s.i))
                offer == Cardinality(seen) = 1 \/ Bad("Ambiguous") \/ Bad("Absent")
            IN Update([Here EXCEPT !.seen = seen, !.scanned = TRUE,
                    !.hint = IF offer THEN Height(s.i) ELSE -1],
                    IF offer THEN "Review" ELSE "Halt")

Review ==
    /\ s.pc = "Review"
    /\ IF Case("Decline") /\ ~Bad("Decline") THEN Stop
       ELSE Update([Here EXCEPT !.approved = ~Case("Decline")],"Check")
Check ==
    /\ s.pc = "Check"
    /\ LET hint == IF Case("Hint") THEN Here.hint+1 ELSE Here.hint
           now == IF Case("Added") THEN Matches(s.i) \cup {99} ELSE Matches(s.i)
           changed == StopAt(s.i) /\ run \in {"Role","Policy","Conflict","Overlap"}
           ok == ~changed /\ hint = Here.hint /\ now = {hint}
       IN IF ok \/ Bad(run)
          THEN Update([Here EXCEPT !.checks = @+1, !.hint = hint],"Resolve")
          ELSE Stop
Resolve ==
    /\ s.pc = "Resolve"
    /\ IF Case("LostBefore") \/ Case("TreasuryMiss") THEN Update(Here,"Observe")
       ELSE IF Here.status = "Pending" \/ Bad("Replay")
       THEN Update([Here EXCEPT !.status = "Paid", !.block = Here.hint, !.applied = @+1,
                     !.reply = ~Case("LostAfter")],
                     IF Case("Replay") /\ Here.applied = 0 THEN "Resolve" ELSE "Observe")
       ELSE Update(Here,"Observe")
Observe ==
    /\ s.pc = "Observe"
    /\ LET read == CASE Case("ExpiredLog") \/ Case("Unreadable") -> -1
                      [] Case("WrongBlock") -> 1
                      [] OTHER -> Here.block
           ok == read = Here.hint \/ (Fault = "TrustReply" /\ Here.reply)
       IN Update([Here EXCEPT !.observed = read, !.confirmed = ok],
                 IF s.i = 1 /\ (ok \/ Fault = "Premature") THEN "Proceed" ELSE "Halt")
Proceed ==
    /\ s.pc = "Proceed"
    /\ Move([s EXCEPT !.pc = "Admit", !.i = 2,
                   !.legs[1] = IF Fault = "Alias" THEN Empty ELSE @,
                   !.escrow = IF Fault = "Rights" THEN 0 ELSE @])
Finish ==
    /\ s.pc = "Halt"
    /\ IF Fault = "Burn" /\ s.i = 2 /\ Here.confirmed
       THEN Move([s EXCEPT !.burn = Net]) ELSE UNCHANGED vars
Next == Admit \/ Ledger \/ Reconnect \/ Scan \/ Review \/ Check \/ Resolve \/ Observe \/ Proceed \/ Finish
Spec == Init /\ [][Next]_vars

LegSafe(i) ==
    LET q == s.legs[i] IN
    /\ q.calls \in 0..1 /\ q.checks \in 0..1 /\ q.applied \in 0..1
    /\ q.spent \in {0, Amount(i)}
    /\ q.arrived = IF q.spent = 0 THEN 0 ELSE Amount(i)-Fee
    /\ q.spent > 0 => q.calls = 1 /\ q.status \in {"Paid","Pending"}
    /\ q.scanned => q.seen = Matches(i) /\ Observed(i) = Expected(i) /\ ~(StopAt(i) /\ run \in Invalid)
    /\ q.hint # -1 => q.scanned /\ Matches(i) = {q.hint}
    /\ q.checks > 0 => q.approved /\ q.hint = Height(i) /\
                       ~(StopAt(i) /\ run \in Races \cup {"Overlap"})
    /\ q.status = "Paid" => q.applied = 1 /\ q.checks = 1 /\
         q.spent = Amount(i) /\ q.block = Height(i)
    /\ q.confirmed => q.status = "Paid" /\ q.observed = q.block /\ q.block = q.hint
RevenueSafe ==
    /\ s.free = Free /\ s.escrow = Right /\ s.burn = 0
    /\ Balance - s.legs[1].spent >= s.free + s.escrow
    /\ s.legs[1].spent <= Unpaid /\ s.legs[2].spent <= s.legs[1].arrived
    /\ ~Allowed => s.legs[1].calls = 0
    /\ run = "NoDispatch" => s.legs[2].calls = 0
    /\ s.i = 2 => s.legs[1].confirmed
    /\ s.legs[2].status = "Paid" => s.legs[2].block # s.legs[1].block
    /\ \A i \in 1..2: LegSafe(i)

Done(op) == run = op /\ s.pc = "Halt"
Held(op) == Done(op) /\ Here.status = "Pending"
NeverDelivered == ~(Done("Delivered") /\ Here.confirmed /\ Here.arrived = Net /\ Net = 54)
NeverZero == ~(Done("Zero") /\ s.legs[1].block = 0 /\ Here.confirmed)
NeverRefused == ~(Done("Refused") /\ Here.status = "Refused")
NeverUnknown == ~(Held("Unknown") /\ Here.spent = 0 /\ s.i = 1)
NeverTrap == ~(Done("Trap") /\ Here.confirmed /\ Here.calls = 1)
NeverNoDispatch == ~(Done("NoDispatch") /\ Here.calls = 0)
NeverBacking == ~(Done("Backing") /\ s.legs[1].calls = 0)
NeverEarned == ~(Done("Earned") /\ s.legs[1].calls = 0)
NeverBusy == ~(Done("Busy") /\ s.legs[1].calls = 0)
NeverAuthority == ~(Done("Authority") /\ s.legs[1].calls = 0)
NeverSameId == ~(Done("Delivered") /\ Leg(1).id = Leg(2).id /\
                 s.legs[1].block = 5 /\ s.legs[2].block = 15 /\ s.burn = 0)
NeverAllowance == ~(Held("Allowance") /\ ~Here.scanned)
NeverDirection == ~(Held("Direction") /\ ~Here.scanned)
NeverScope == ~(Held("Scope") /\ Here.checks = 0)
NeverGap == ~(Held("Archive") /\ ~Here.scanned)
NeverUntrusted == ~(Held("Tip") /\ ~Here.scanned)
NeverAbsent == ~(Held("Absent") /\ Here.seen = {} /\ Here.checks = 0)
NeverRetained == ~(Held("Retained") /\ Here.seen = {1,15} /\ Here.checks = 0)
NeverAmbiguous == ~(Held("Ambiguous") /\ Here.seen = {15,16} /\ Here.checks = 0)
NeverDecline == ~(Held("Decline") /\ Here.checks = 0)
NeverOverlap == ~(Held("Overlap") /\ Here.checks = 0)
NeverStale == ~(Held("Policy") /\ Here.checks = 0)
NeverLostBefore == ~(Held("LostBefore") /\ Here.checks = 1 /\ ~Here.confirmed)
NeverLostAfter == ~(Done("LostAfter") /\ Here.confirmed /\ ~Here.reply)
NeverWrongBlock == ~(Done("WrongBlock") /\ Here.applied = 1 /\ ~Here.confirmed)
NeverUnreadable == ~(Done("Unreadable") /\ Here.applied = 1 /\ ~Here.confirmed)
NeverExpiredLog == ~(Done("ExpiredLog") /\ Here.applied = 1 /\ ~Here.confirmed)
NeverReplay == ~(Done("Replay") /\ Here.applied = 1 /\ Here.confirmed)
NeverTreasuryMiss == ~(Held("TreasuryMiss") /\ s.i = 1 /\ s.legs[2].calls = 0)
=============================================================================
