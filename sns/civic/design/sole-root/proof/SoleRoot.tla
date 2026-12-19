------------------------------ MODULE SoleRoot ------------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
Mgmt == INSTANCE ICManagement
CONSTANT Fault

\* Two immutable applications with distinct pinned controller sets.
\* Install terms are visible to the original owners and prospective bidders.
Apps == 1..2
Root == "root"
Sole == {Root}
Original(i) == IF i = 1 THEN {"Alice","AliceBackup"} ELSE {"Bob"}
Extra(i) == Sole \cup Original(i)
Wrong == {"outsider"}
Expected(i) == IF i = 1 THEN "A" ELSE "B"

\* phase belongs to Swap, outcome is Root's authenticated observation.
\* world and image belong to the IC, row includes dispatch observations.
VARIABLES phase, due, outcome, bids, cash, world, image, row, late, event
vars == <<phase,due,outcome,bids,cash,world,image,row,late,event>>
Won == phase \in {"Committed","Live"}
Lost == phase \in {"Aborted","Cancelled"}
Final == Won \/ Lost
Decision == IF Won THEN "Committed" ELSE phase
Restoring == outcome \in {"Aborted","Cancelled"}
AllVerified == \A i \in Apps : row[i] = "Verified"
Protected == \A i \in Apps : world[i] = Sole /\ image[i] = Expected(i)
RefundDue == phase = "Aborted" /\ bids > 0 /\ cash = "Held"
Restored == \A i \in Apps : row[i] = "Confirmed"
CanRefund == RefundDue /\ (Fault # "Withhold" \/ Restored)
CanSet(i,sender) ==
    Mgmt!CanManage(Mgmt!Target(i,1,Mgmt!Policy(world[i],{},{},FALSE),1),sender)

Init ==
    /\ phase = "Preparing" /\ due = FALSE /\ outcome = "Unknown"
    /\ bids = 0 /\ cash = "Empty"
    /\ world = [i \in Apps |-> Original(i)]
    /\ image = [i \in Apps |-> Expected(i)]
    /\ row = [i \in Apps |-> "Initial"]
    /\ late = 0 /\ event = ""

\* Owner/installer accepts the exact published immutable terms only if
\* the management observation proves the original controller set and hash.
Capture(i,validOwnerProof) ==
    /\ phase = "Preparing" /\ ~due /\ row[i] = "Initial"
    /\ world[i] = Original(i) /\ image[i] = Expected(i)
    /\ LET ok == validOwnerProof \/ Fault = "Forged"
       IN /\ row' = IF ok THEN [row EXCEPT ![i] = "Captured"] ELSE row
          /\ event' = IF validOwnerProof THEN "" ELSE IF ok THEN "Forged" ELSE "RejectedOwner"
    /\ UNCHANGED <<phase,due,outcome,bids,cash,world,image,late>>
Offer(i) ==
    /\ phase = "Preparing" /\ ~due /\ row[i] \in {"Captured","Extra"}
    /\ row' = [row EXCEPT ![i] = "Pending"] /\ event' = ""
    /\ UNCHANGED <<phase,due,outcome,bids,cash,world,image,late>>
Land(i,kind) ==
    /\ row[i] = "Pending"
    /\ \E sender \in Original(i) : CanSet(i,sender)
    /\ world' = [world EXCEPT ![i] = IF kind = "Extra" THEN Extra(i) ELSE Sole]
    /\ image' = [image EXCEPT ![i] = IF kind = "Changed" THEN "X" ELSE Expected(i)]
    /\ row' = [row EXCEPT ![i] = kind]
    /\ event' = IF phase = "Cancelled" THEN "LateHandoff" ELSE ""
    /\ UNCHANGED <<phase,due,outcome,bids,cash,late>>
Register(i,exactTarget) ==
    /\ phase = "Preparing" /\ ~due /\ row[i] \in {"Held","Extra","Changed"}
    /\ LET ok == /\ (world[i] = Sole \/ Fault = "Extra")
                 /\ (image[i] = Expected(i) \/ Fault = "Hash")
                 /\ (exactTarget \/ Fault = "Target")
       IN /\ row' = IF ok THEN [row EXCEPT ![i] = "Verified"] ELSE row
          /\ event' = IF ~exactTarget THEN (IF ok THEN "WrongApp" ELSE "OtherApp")
                      ELSE IF ok THEN ""
                      ELSE IF world[i] # Sole THEN "BadControllers" ELSE "BadHash"
    /\ UNCHANGED <<phase,due,outcome,bids,cash,world,image,late>>
Open ==
    /\ phase = "Preparing"
    /\ AllVerified \/ (Fault = "EarlyOpen" /\ row[1] = "Verified")
    /\ ~due \/ Fault = "ExpiredOpen"
    /\ phase' = "Open" /\ event' = IF due THEN "ExpiredOpen" ELSE ""
    /\ UNCHANGED <<due,outcome,bids,cash,world,image,row,late>>
Bid ==
    /\ phase = "Open" /\ ~due /\ bids < 2
    /\ bids' = bids + 1 /\ cash' = "Held" /\ event' = ""
    /\ UNCHANGED <<phase,due,outcome,world,image,row,late>>
Tick ==
    /\ ~due /\ due' = TRUE /\ event' = ""
    /\ UNCHANGED <<phase,outcome,bids,cash,world,image,row,late>>
\* Deadline can elapse during transfer or while a read is outstanding.
\* The first successful wake or helper closes once using current state.
Close ==
    /\ phase \in {"Preparing","Open"} /\ (due \/ bids = 2)
    /\ Fault # "NoWake"
    /\ phase' = IF phase = "Preparing" THEN "Cancelled"
                ELSE IF bids = 2 THEN "Committed" ELSE "Aborted"
    /\ event' = "Closed" /\ UNCHANGED <<due,outcome,bids,cash,world,image,row,late>>
ObserveDecision(exact) ==
    /\ Final
    /\ LET ok == exact /\ outcome = "Unknown"
       IN /\ outcome' = IF ok THEN Decision
                        ELSE IF (~exact /\ Fault = "Reopen" /\ outcome = "Committed")
                             THEN "Aborted" ELSE outcome
          /\ event' = IF ok THEN "Locked" ELSE "RejectedOutcome"
    /\ UNCHANGED <<phase,due,bids,cash,world,image,row,late>>

\* Only Root may restore, only to the per-app preverified original set.
\* No management write at all is required for a successful sale.
Send(i) ==
    /\ Restoring /\ row[i] \in {"Held","Extra","Changed","Verified","Blocked"}
    /\ world[i] \in {Sole,Extra(i)} /\ CanSet(i,Root)
    /\ IC!Dispatched(TRUE,0,TRUE,TRUE)
    /\ event' = IF row[i] = "Blocked" THEN "Retried" ELSE ""
    /\ row' = [row EXCEPT ![i] = "Sent"]
    /\ UNCHANGED <<phase,due,outcome,bids,cash,world,image,late>>
Payload(i) == IF Fault = "Substitute" THEN Original(3-i) ELSE Original(i)
Settings(i,controllers) ==
    IF CanSet(i,Root) THEN [world EXCEPT ![i] = controllers] ELSE world
Effect(i) ==
    /\ row[i] = "Sent"
    /\ world' = Settings(i, Payload(i))
    /\ LET accepted == CanSet(i,Root)
           mistaken == ~accepted /\ Fault = "CreditDenial"
       IN /\ row' = [row EXCEPT ![i] = IF accepted THEN "Reply"
                                      ELSE IF mistaken THEN "Confirmed" ELSE "Blocked"]
          /\ event' = IF mistaken THEN "Guessed" ELSE IF accepted THEN "" ELSE "Denied"
    /\ UNCHANGED <<phase,due,outcome,bids,cash,image,late>>
\* Bounded-wait uncertainty or conclusive failure before observing
\* the effect. At most one delayed request in the network at a time.
Miss(i,delayed) ==
    /\ row[i] = "Sent" /\ (~delayed \/ late = 0)
    /\ late' = IF delayed THEN i ELSE late
    /\ row' = [row EXCEPT ![i] = IF Fault = "Assume" THEN "Confirmed" ELSE "Blocked"]
    /\ event' = IF delayed THEN "Delayed" ELSE "Unavailable"
    /\ UNCHANGED <<phase,due,outcome,bids,cash,image,world>>
Delayed(i) ==
    /\ late = i
    /\ world' = Settings(i, IF Fault = "Redirect" THEN Wrong ELSE Payload(i))
    /\ late' = 0
    /\ event' = IF row[i] = "Confirmed" THEN "LateDuplicate" ELSE "LateEffect"
    /\ UNCHANGED <<phase,due,outcome,bids,cash,image,row>>
\* If a callback traps, the old local record survives. The already
\* committed remote controller change remains. Recovery also scans stale
\* dispatched rows, here represented by a separate timeout transition.
Reply(i,returns) ==
    /\ row[i] = "Reply"
    \* Sent, Reply and Trapped project the same durable dispatch. The
    \* model marks that a delivered callback cannot execute twice.
    /\ LET local == IC!Commit("Sent","Confirmed",returns,TRUE)
       IN row' = [row EXCEPT ![i] = IF local = "Sent" THEN "Trapped" ELSE local]
    /\ event' = IF returns THEN "Ack" ELSE "Trap"
    /\ UNCHANGED <<phase,due,outcome,bids,cash,image,world,late>>
Lose(i) ==
    /\ row[i] \in {"Reply","Trapped"}
    /\ row' = [row EXCEPT ![i] = "Blocked"] /\ event' = "Lost"
    /\ UNCHANGED <<phase,due,outcome,bids,cash,image,world,late>>
\* Only an authenticated read on the exact app, launch and receipt key
\* may count. A stale or wrong-app observation is a refusal.
Observe(i,exactKey) ==
    /\ row[i] = "Blocked"
    /\ LET ok == (exactKey /\ world[i] = Original(i)) \/ Fault = "BadEvidence"
       IN /\ row' = IF ok THEN [row EXCEPT ![i] = "Confirmed"] ELSE row
          /\ event' = IF ok THEN (IF exactKey THEN "Recovered" ELSE "WrongKey")
                      ELSE IF exactKey THEN "Unchanged" ELSE "Mismatch"
    /\ UNCHANGED <<phase,due,outcome,bids,cash,image,world,late>>
Untrusted(i) ==
    /\ phase \in {"Open","Committed","Live"} /\ CanSet(i,Root)
    /\ LET returnOnSuccess == Won /\ Fault = "Release"
       IN /\ world' = IF returnOnSuccess THEN Settings(i,Original(i))
                      ELSE IF Fault = "Unauthorized" THEN Settings(i,Wrong) ELSE world
          /\ event' = "Refused"
    /\ UNCHANGED <<phase,due,outcome,bids,cash,image,row,late>>

\* Sweep projects individual stakes and ICP transfers already confirmed by
\* the existing payment and settlement workflows. No controller wait.
Sweep ==
    /\ phase = "Committed" /\ cash = "Held"
    /\ (Fault # "WaitReceipt" \/ outcome = "Committed")
    /\ cash' = "Swept" /\ event' = ""
    /\ UNCHANGED <<phase,due,outcome,bids,world,image,row,late>>
Activate ==
    /\ phase = "Committed" /\ cash = "Swept"
    /\ phase' = "Live" /\ event' = ""
    /\ UNCHANGED <<due,outcome,bids,cash,world,image,row,late>>
Refund ==
    /\ CanRefund /\ cash' = "Refunded"
    /\ event' = "" /\ UNCHANGED <<phase,due,outcome,bids,world,image,row,late>>
Work(i) ==
    Send(i) \/ Effect(i) \/ Miss(i,FALSE) \/ Miss(i,TRUE) \/ Delayed(i)
    \/ Reply(i,TRUE) \/ Reply(i,FALSE) \/ Lose(i)
    \/ Observe(i,TRUE) \/ Observe(i,FALSE)
Next ==
    \/ Open \/ Bid \/ Tick \/ Close \/ Sweep \/ Activate \/ Refund
    \/ ObserveDecision(TRUE) \/ ObserveDecision(FALSE)
    \/ \E i \in Apps : Capture(i,TRUE) \/ Capture(i,FALSE) \/ Offer(i)
                      \/ (\E k \in {"Held","Extra","Changed"} : Land(i,k))
                      \/ Register(i,TRUE) \/ Register(i,FALSE) \/ Work(i) \/ Untrusted(i)
    \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

Accounting == bids \in 0..2 /\ cash \in {"Empty","Held","Swept","Refunded"}
SoleSafe ==
    /\ Accounting
    /\ event \notin {"ExpiredOpen","WrongApp","WrongKey","Guessed","Forged"}
    /\ (outcome # "Unknown" => Final /\ outcome = Decision)
    /\ (phase = "Open" \/ Won => AllVerified /\ Protected)
    /\ (Won => bids = 2)
    /\ (phase \in {"Preparing","Cancelled"} => bids = 0 /\ cash = "Empty")
    /\ (phase = "Aborted" => bids < 2)
    /\ (cash = "Swept" => Won)
    /\ (phase = "Live" => cash = "Swept")
    /\ (cash = "Refunded" => phase = "Aborted" /\ bids > 0)
    /\ (RefundDue => CanRefund)
    /\ \A i \in Apps :
        /\ (row[i] = "Verified" => world[i] = Sole /\ image[i] = Expected(i))
        /\ (row[i] = "Confirmed" => Lost /\ world[i] = Original(i))
        /\ world[i] \in {Sole, Extra(i), Original(i)}

NeverRejectedOwner == event # "RejectedOwner"
NeverDenied == event # "Denied"
NeverRefused == ~(event = "Refused" /\ phase = "Live")
NeverExtra == event # "BadControllers"
NeverHash == event # "BadHash"
NeverTarget == event # "OtherApp"
NeverLateHandoff == event # "LateHandoff"
NeverPartialRollback == ~(phase = "Cancelled" /\ row[1] = "Confirmed" /\ row[2] = "Initial")
NeverBid == ~(phase = "Open" /\ bids = 1)
NeverLive == ~(phase = "Live" /\ outcome = "Unknown")
NeverAborted == ~(phase = "Aborted" /\ Restored /\ cash = "Refunded")
NeverRefundFirst == ~(cash = "Refunded" /\ row[1] = "Blocked" /\ ~Restored)
NeverRestoreFirst == ~(RefundDue /\ Restored)
NeverRecovery == ~(event = "Recovered" /\ phase = "Aborted" /\ cash = "Refunded")
NeverRetried == event # "Retried"
NeverLateDuplicate == event # "LateDuplicate"
NeverAfterTrap == ~(event = "Trap" /\ phase = "Aborted" /\ world[1] = Original(1))
NeverMismatch == event # "Mismatch"
NeverOutcomeLock == ~(event = "RejectedOutcome" /\ Won /\ outcome = "Committed")
NeverDue == ~(phase = "Open" /\ due /\ bids = 1)
NeverBlocked == event # "Unavailable"

\* Successful timer/keeper service makes no assumption that settings calls
\* or Root's observation of Swap's terminal outcome will ever succeed.
MemberService ==
    Spec /\ WF_vars(Tick) /\ WF_vars(Close) /\ WF_vars(Sweep)
         /\ WF_vars(Activate) /\ WF_vars(Refund)
MemberProgress ==
    /\ (phase \in {"Preparing","Open"}) ~> Final
    /\ (phase = "Committed") ~> (phase = "Live")
    /\ RefundDue ~> (cash = "Refunded")
ControllerService ==
    /\ MemberService /\ WF_vars(ObserveDecision(TRUE))
    /\ \A i \in Apps :
        /\ WF_vars(Land(i,"Held")) /\ WF_vars(Send(i)) /\ SF_vars(Effect(i))
        /\ WF_vars(Reply(i,TRUE)) /\ WF_vars(Lose(i)) /\ WF_vars(Observe(i,TRUE))
ControllerProgress ==
    /\ (phase = "Aborted") ~> Restored
    /\ \A i \in Apps :
         (phase = "Cancelled" /\ row[i] \notin {"Initial","Captured"})
           ~> (row[i] = "Confirmed")
=============================================================================
