----------------------------- MODULE CreatorRecovery -----------------------------
EXTENDS Integers, FiniteSets

CONSTANT Fault
VARIABLES lane, run, s
vars == <<lane, run, s>>

Payments == {"Stage","Pull","Withdraw"}
Scope == {"Owner","Network","Manager","Registry","Request","Ticket","Lane","Terms"}
BadScan == {"Missing","Gap","Uncertified","Ambiguous","PriorMatch"}
Races == {"Decline","Signer","Changed","NewMatch","Hint"}
Scenarios == Scope \cup BadScan \cup Races \cup
    {"Paid","Zero","Overlap","Stale","Discard","Refusal","Malformed",
     "Unadmitted","Interrupted","NoEffect","Lost","LostBefore","WrongStatus","Unreadable",
     "Disagree","Replay","AlreadyStarted","StartedDuringRead","Legacy"}
Passcode == {"Return","Consume","ReturnLost"}
Price == 3
NewPrice == 5
Amount == CASE lane = "Stage" -> 14 [] OTHER -> 12
Fee == IF lane = "Pull" THEN 3 ELSE 2
Gross == IF lane = "Pull" THEN Amount + Fee ELSE Amount
Net == Gross - Fee
Start == IF lane = "Withdraw" THEN Gross ELSE IF lane = "Right" THEN 12 ELSE 0

\* The same request number can occur under another owner or registry.
\* The movement receipt adds the registry-issued ticket and ledger binding.
Key == [owner |-> 1, network |-> 1, registry |-> 1, manager |-> 1,
        id |-> 1, ticket |-> 7, method |-> lane, terms |-> 1]
Saved == CASE run = "Owner" -> [Key EXCEPT !.owner = 2]
           [] run = "Network" -> [Key EXCEPT !.network = 2]
           [] run = "Manager" -> [Key EXCEPT !.manager = 2]
           [] run = "Registry" -> [Key EXCEPT !.registry = 2]
           [] run = "Request" -> [Key EXCEPT !.id = 2]
           [] run = "Ticket" -> [Key EXCEPT !.ticket = 9]
           [] run = "Lane" -> [Key EXCEPT !.method = "Other"]
           [] run = "Terms" -> [Key EXCEPT !.terms = 2]
           [] OTHER -> Key
\* PriorMatch resumes after checking matching block zero. The next block
\* also matches. Both must count even when the wallet was restarted.
Old == IF run = "PriorMatch" THEN {0} ELSE {}
Fresh == CASE run = "Missing" -> {}
           [] run = "Ambiguous" -> {0,1}
           [] run = "Zero" -> {0}
           [] OTHER -> {1}
Matches == Old \cup Fresh
Complete == Key = Saved /\ run \notin {"Gap","Uncertified"}
Admitted == run \notin {"Refusal","Malformed","Unadmitted"}

Init ==
    /\ lane \in Payments \cup {"Right"}
    /\ run \in (IF lane = "Right" THEN Passcode ELSE Scenarios)
    /\ s = [pc |-> "Enroll", anchored |-> FALSE, log |-> 0, calls |-> 0, attempts |-> 0,
            row |-> "None", free |-> Start, held |-> 0, returns |-> 0,
            seen |-> Old, tip |-> IF Old = {} THEN -1 ELSE 0, hint |-> -1,
            approved |-> FALSE, applied |-> 0, block |-> -1,
            restarted |-> FALSE, dropped |-> FALSE, delivered |-> FALSE]
Move(r) == s' = r /\ UNCHANGED <<lane, run>>
Halt == Move([s EXCEPT !.pc = "Halt"])

\* An optional certified tip can be saved only if the original command
\* is absent both before and after the read. A pre-existing pending row
\* without a wallet intent starts at genesis, never from a later tip.
Enroll ==
    /\ s.pc = "Enroll"
    /\ IF run = "Legacy"
       THEN Move([s EXCEPT !.pc = "Scan", !.row = "Pending",
                         !.free = 0, !.held = IF lane = "Withdraw" THEN Gross ELSE 0,
                         !.anchored = (Fault = "LegacyTip")])
       ELSE IF run = "AlreadyStarted" /\ Fault # "LateStart" THEN Halt
       ELSE Move([s EXCEPT !.pc = "AfterTip"])
AfterTip ==
    /\ s.pc = "AfterTip"
    /\ IF run = "StartedDuringRead" /\ Fault # "RaceStart" THEN Halt
       ELSE Move([s EXCEPT !.pc = "Insert", !.anchored = (run # "Zero")])

\* Two prompts can see the same unused ID. Insert is one shared compare
\* and store. The second prompt cannot override a durable prior intent.
Insert ==
    /\ s.pc = "Insert"
    /\ Move([s EXCEPT !.log = IF Fault = "LateInsert" THEN 0 ELSE 1,
                      !.pc = IF run = "Overlap" THEN "Contend" ELSE "Review"])
Contend ==
    /\ s.pc = "Contend"
    /\ IF s.log = 0 \/ Fault = "Overlap"
       THEN Move([s EXCEPT !.pc = "Review", !.log = 2]) ELSE Move([s EXCEPT !.pc = "Review"])
Review ==
    /\ s.pc = "Review"
    /\ CASE run = "Interrupted" -> Move([s EXCEPT !.pc = "Restart"])
         [] run \in {"Stale","Discard"} /\ Fault # "Stale" ->
            Move([s EXCEPT !.pc = "Reuse", !.log = 0])
         [] OTHER -> Move([s EXCEPT !.pc = "Dispatch", !.calls = @ + 1])
\* A late cleanup for the old plan must not erase a replacement intent.
Reuse ==
    /\ s.pc = "Reuse"
    /\ Move([s EXCEPT !.pc = "Cleanup", !.log = 2])
Cleanup ==
    /\ s.pc = "Cleanup"
    /\ Move([s EXCEPT !.pc = "Halt", !.log = IF s.log = 1 \/ Fault = "Discard" THEN 0 ELSE @])

Dispatch ==
    /\ s.pc = "Dispatch"
    /\ CASE run = "Refusal" -> Move([s EXCEPT !.pc = "Reuse", !.log = 0])
         [] ~Admitted ->
              Move([s EXCEPT !.pc = "Restart", !.log = IF Fault = run THEN 0 ELSE @])
         [] lane = "Right" ->
              Move([s EXCEPT !.pc = "Redeem", !.row = "Ready", !.free = @ - Price])
         [] OTHER ->
              Move([s EXCEPT !.pc = "Ledger", !.row = "Pending",
                         !.free = IF lane = "Withdraw" THEN @ - Gross ELSE @,
                         !.held = IF lane = "Withdraw" THEN Gross ELSE 0])

\* This branch abbreviates issuance with its own ticket followed by a
\* distinct command. Return competes with consumption after repricing.
Redeem ==
    /\ s.pc = "Redeem"
    /\ IF run = "Consume"
       THEN Move([s EXCEPT !.row = "Consumed", !.pc = "RetryRight"])
       ELSE Move([s EXCEPT !.row = "Returned", !.returns = @ + 1,
               !.free = @ + (IF Fault = "Price" THEN NewPrice ELSE Price),
               !.pc = IF run = "ReturnLost" THEN "Restart" ELSE "RetryRight"])
RetryRight ==
    /\ s.pc = "RetryRight"
    /\ IF s.row = "Ready" \/ Fault = "RepeatReturn"
       THEN Move([s EXCEPT !.pc = "Halt", !.returns = @ + 1, !.free = @ + Price])
       ELSE Halt

\* A registry admission consumes this request number even if the ledger
\* explicitly refuses. A dropped reply cannot restore the withdrawal.
Ledger ==
    /\ s.pc = "Ledger"
    /\ IF run = "NoEffect"
       THEN Move([s EXCEPT !.pc = "Halt", !.row = "Refused", !.free = @ + s.held, !.held = 0])
       ELSE Move([s EXCEPT !.pc = "Restart",
                         !.free = IF Fault = "Release" THEN @ + s.held ELSE @])
Restart ==
    /\ s.pc = "Restart"
    /\ Move([s EXCEPT !.restarted = TRUE,
              !.calls = IF Fault = "Retry" THEN @ + 1 ELSE @,
              !.log = IF Fault = "Forget" THEN 0 ELSE @,
              !.pc = CASE s.row = "Pending" -> "Scan"
                       [] s.row = "Returned" -> "RetryRight"
                       [] OTHER -> "Halt"])
Scan ==
    /\ s.pc = "Scan"
    /\ LET seen == (IF Fault = "PriorMatch" THEN {} ELSE s.seen) \cup Fresh
           bound == Saved = Key \/ (run \in Scope /\ Fault = run)
           sound == (run # "Gap" \/ Fault = "Gap") /\
                    (run # "Uncertified" \/ Fault = "Uncertified")
           offer == Cardinality(seen) = 1 \/ (run \in {"Missing","Ambiguous"} /\ Fault = run)
       IN IF ~bound \/ ~sound THEN Halt
          ELSE Move([s EXCEPT !.seen = seen, !.tip = 1,
                         !.hint = IF offer THEN (IF 0 \in seen THEN 0 ELSE 1) ELSE -1,
                         !.pc = IF offer THEN "Approval" ELSE "Halt"])
Approval ==
    /\ s.pc = "Approval"
    /\ IF run = "Decline" /\ Fault # "Decline" THEN Halt
       ELSE Move([s EXCEPT !.approved = (run # "Decline"), !.pc = "Check"])
Check ==
    /\ s.pc = "Check"
    /\ LET signer == IF run = "Signer" THEN 2 ELSE Key.owner
           now == IF run = "Changed" THEN [Key EXCEPT !.ticket = 9] ELSE Key
           offered == IF run = "Hint" THEN 1 - s.hint ELSE s.hint
           current == IF run = "NewMatch" THEN Matches \cup {2} ELSE Matches
       IN IF (signer = Key.owner \/ Fault = "Signer") /\
             (now = Key \/ Fault = "Changed") /\
             (offered = s.hint \/ Fault = "Hint") /\
             (current = {s.hint} \/ Fault = "NewMatch")
          THEN Move([s EXCEPT !.pc = "Resolve", !.hint = offered, !.attempts = @ + 1])
          ELSE Halt
\* The registry checks the exact stored movement independently of the
\* wallet. A second resolve sees an already settled row.
Resolve ==
    /\ s.pc = "Resolve"
    /\ IF run = "LostBefore" THEN Move([s EXCEPT !.pc = "ReadAgain", !.dropped = TRUE])
       ELSE IF (s.row = "Pending" \/ Fault = "Replay") /\
          (run # "Disagree" \/ Fault = "Disagree")
       THEN Move([s EXCEPT !.applied = @ + 1, !.held = 0, !.row = "Done",
                  !.free = CASE lane = "Withdraw" -> @
                               [] lane = "Stage" /\ Fault = "Gross" -> @ + Amount
                               [] lane = "Pull" /\ Fault = "DoubleFee" -> @ + Amount - Fee
                               [] OTHER -> @ + Net,
                  !.dropped = (run = "Lost"),
                  !.pc = CASE run = "Replay" /\ s.applied = 0 -> "Resolve"
                           [] run = "Lost" -> "ReadAgain"
                           [] OTHER -> "Inspect"])
       ELSE IF s.row = "Done" THEN Move([s EXCEPT !.pc = "Inspect"]) ELSE Halt
ReadAgain ==
    /\ s.pc = "ReadAgain"
    /\ Move([s EXCEPT !.pc = IF s.row = "Done" THEN "Inspect" ELSE "Halt",
               !.attempts = IF Fault = "ReconcileAgain" THEN @ + 1 ELSE @,
               !.delivered = (Fault = "Assume")])
Inspect ==
    /\ s.pc = "Inspect"
    /\ LET block == CASE run = "WrongStatus" -> 1 - s.hint
                       [] run = "Unreadable" -> -1
                       [] OTHER -> s.hint
       IN Move([s EXCEPT !.block = block, !.delivered = (block = s.hint \/ Fault = "TrustReply"),
                !.pc = "Halt"])
Next == Enroll \/ AfterTip \/ Insert \/ Contend \/ Review \/ Reuse \/ Cleanup \/ Dispatch \/ Redeem \/ RetryRight \/
        Ledger \/ Restart \/ Scan \/ Approval \/ Check \/ Resolve \/ ReadAgain \/ Inspect \/
        (s.pc = "Halt" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

CreatorSafe ==
    /\ s.anchored => run \notin {"AlreadyStarted","StartedDuringRead","Legacy"}
    /\ run = "Legacy" => s.log = 0 /\ s.calls = 0
    /\ s.calls \in 0..1
    /\ s.calls > 0 /\ run # "Refusal" => s.log = 1
    /\ s.pc = "Dispatch" => s.log = 1 /\ run \notin {"Stale","Discard","Interrupted"}
    /\ s.pc = "Reuse" => s.log = 0 /\ run \in {"Stale","Discard","Refusal"}
    /\ s.pc = "Halt" /\ run \in {"Stale","Discard","Refusal"} => s.log = 2
    /\ run = "Interrupted" /\ s.restarted => s.log = 1 /\ s.calls = 0
    /\ s.restarted /\ run # "Interrupted" => s.calls = 1
    /\ s.row = "Pending" /\ lane = "Withdraw" => s.free = 0 /\ s.held = Gross
    /\ s.row = "Pending" /\ lane # "Withdraw" => s.free = 0 /\ s.held = 0
    /\ s.row = "Refused" => s.free = Start /\ s.held = 0 /\ s.log = 1
    /\ s.row \in {"Ready","Consumed"} => s.free = Start - Price /\ s.returns = 0
    /\ s.row = "Returned" => s.free = Start /\ s.returns = 1
    /\ s.tip = 1 => Complete /\ s.seen = Matches
    /\ s.hint # -1 => s.tip = 1 /\ Matches = {s.hint}
    /\ s.attempts \in 0..1
    /\ s.attempts > 0 => s.approved /\ run \notin Races /\ s.hint # -1
    /\ s.applied \in 0..1
    /\ s.row = "Done" => s.applied = 1 /\ s.attempts = 1 /\ run # "Disagree" /\
                          s.held = 0 /\ s.free = (IF lane = "Withdraw" THEN 0 ELSE 12)
    /\ s.delivered => s.row = "Done" /\ s.block = s.hint /\ s.pc = "Halt"

Stopped(kind) == s.pc = "Halt" /\ kind = run
Blocked(kind) == Stopped(kind) /\ s.row = "Pending" /\ s.attempts = 0
NeverStage == ~(s.delivered /\ lane = "Stage" /\ s.free = 12 /\ Gross = 14)
NeverPull == ~(s.delivered /\ lane = "Pull" /\ s.free = 12 /\ Gross = 15)
NeverWithdraw == ~(s.delivered /\ lane = "Withdraw" /\ s.free = 0 /\ Net = 10)
NeverZero == ~(s.delivered /\ s.hint = 0 /\ ~s.anchored)
NeverLegacy == ~(s.delivered /\ run = "Legacy" /\ s.log = 0 /\ ~s.anchored)
NeverLate == ~Stopped("AlreadyStarted")
NeverRaced == ~Stopped("StartedDuringRead")
NeverOverlap == ~(Stopped("Overlap") /\ s.delivered /\ s.calls = 1)
NeverRefusal == ~(Stopped("Refusal") /\ s.log = 2)
NeverReused == ~(Stopped("Discard") /\ s.log = 2 /\ s.calls = 0)
NeverStale == ~(Stopped("Stale") /\ s.calls = 0)
NeverMalformed == ~(Stopped("Malformed") /\ s.log = 1)
NeverUnknown == ~(Stopped("Unadmitted") /\ s.log = 1 /\ s.calls = 1)
NeverInterrupted == ~(Stopped("Interrupted") /\ s.log = 1 /\ s.calls = 0)
NeverRefused == ~(Stopped("NoEffect") /\ lane = "Withdraw" /\ s.free = 12 /\ s.log = 1)
NeverConsumed == ~(Stopped("Consume") /\ s.row = "Consumed" /\ s.free = 9)
NeverReturned == ~(Stopped("Return") /\ s.returns = 1 /\ s.free = 12)
NeverRepriced == ~(Stopped("ReturnLost") /\ s.restarted /\ s.returns = 1 /\ s.free = 12)
NeverTicket == ~Blocked("Ticket")
NeverLane == ~Blocked("Lane")
NeverScope == ~Blocked("Network")
NeverTerms == ~Blocked("Terms")
NeverGap == ~(Blocked("Gap") /\ s.tip = -1)
NeverUncertified == ~Blocked("Uncertified")
NeverAbsent == ~(Blocked("Missing") /\ lane = "Withdraw" /\ s.held = 12)
NeverMany == ~(Blocked("Ambiguous") /\ s.seen = {0,1})
NeverRetained == ~(Blocked("PriorMatch") /\ s.seen = {0,1})
NeverDecline == ~Blocked("Decline")
NeverSigner == ~Blocked("Signer")
NeverChanged == ~Blocked("Changed")
NeverConflict == ~Blocked("NewMatch")
NeverHint == ~Blocked("Hint")
NeverDisagree == ~(Stopped("Disagree") /\ s.attempts = 1 /\ s.applied = 0)
NeverUncertain == ~(Stopped("LostBefore") /\ s.dropped /\ s.row = "Pending")
NeverLost == ~(Stopped("Lost") /\ s.dropped /\ s.delivered)
NeverWrongBlock == ~(Stopped("WrongStatus") /\ s.applied = 1 /\ ~s.delivered)
NeverUnreadable == ~(Stopped("Unreadable") /\ s.applied = 1 /\ ~s.delivered)
NeverReplay == ~(Stopped("Replay") /\ s.delivered /\ s.applied = 1)
=============================================================================
