----------------------------- MODULE ExitRecovery -----------------------------
EXTENDS Integers, FiniteSets, ICRules

CONSTANT Fault
VARIABLES run, s
vars == <<run,s>>
Gross == 12
Fee == 3
Ordinal == 7
Sequence == 1
Blocked == {"Unspent","PriorPending","Cooldown","Rights","Quota","Fee"}
Invalid == {"Owner","Network","Ledger","Registry","Lane","Sequence","Terms",
            "Gap","Uncertified"}
Races == {"Decline","Signer","Changed","NewMatch","Hint","Overlap"}
Scenarios == Blocked \cup Invalid \cup Races \cup
    {"Paid","Zero","Stale","Discard","LostBefore","LostAfter","Interrupted","Legacy",
     "Malformed","Rejected","Refused","Absent","Ambiguous","Retained","WrongOrdinal",
     "Trapped","NoCallback","NoDispatch","Replay","Unknown","WrongBlock","Unreadable","LateEnrollment","ConcurrentEnrollment"}

\* The unchanged ordinary receipt also uses number 1. Its identity belongs
\* to the ordinary namespace, with independent ticket and block numbering.
Prior == [tries |-> IF run = "Unspent" THEN 3 ELSE 4,
          refused |-> run # "PriorPending", rights |-> IF run = "Rights" THEN 1 ELSE 0,
          delay |-> IF run = "Cooldown" THEN 59 ELSE 60,
          capacity |-> run # "Quota", live |-> IF run = "Fee" THEN Fee + 1 ELSE Fee]
Ready == Prior.tries = 4 /\ Prior.refused /\ Prior.rights = 0 /\
         Prior.delay >= 60 /\ Prior.capacity /\ Prior.live = Fee
Ordinary == [id |-> Sequence, state |-> "Paid", block |-> 2]
Old == IF run = "Retained" THEN {0} ELSE {}
Fresh == CASE run = "Absent" -> {}
           [] run = "Ambiguous" -> {0,1}
           [] run = "Zero" -> {0}
           [] OTHER -> {1}
Matches == Old \cup Fresh
CandidateOrdinal == IF run = "WrongOrdinal" THEN Ordinal + 1 ELSE Ordinal

Init ==
    /\ run \in Scenarios
    /\ s = [pc |-> "Enroll", original |-> Ordinary, anchor |-> FALSE,
            log |-> 0, calls |-> 0, sends |-> 0,
            row |-> "Missing", free |-> IF Prior.refused THEN Gross ELSE 0,
            held |-> 0, debit |-> 0, oldHeld |-> IF Prior.refused THEN 0 ELSE Gross,
            seen |-> Old, tip |-> IF Old = {} THEN -1 ELSE 0, hint |-> -1,
            approved |-> FALSE, checks |-> 0, applied |-> 0,
            paidAt |-> -1, observed |-> -1, confirmed |-> FALSE, reply |-> "Missing"]
Move(record) == s' = record /\ UNCHANGED run
Stop == Move([s EXCEPT !.pc = "Halt"])
Reserve(count) == Move([s EXCEPT !.pc = "Ledger", !.sends = count,
                  !.row = "Pending", !.free = 0, !.held = Gross])

\* Enroll only before a withdrawal. The legacy branch joins an existing
\* pending row at genesis without sending the original command again.
Enroll ==
    /\ s.pc = "Enroll"
    /\ IF run = "Legacy" THEN Reserve(0)
       ELSE IF run = "LateEnrollment" /\ Fault # "LateEnrollment" THEN Stop
       ELSE Move([s EXCEPT !.pc = "AfterTip"])
AfterTip ==
    /\ s.pc = "AfterTip"
    /\ IF run = "ConcurrentEnrollment" /\ Fault # "ConcurrentEnrollment" THEN Stop
       ELSE Move([s EXCEPT !.pc = "Eligible", !.anchor = run # "Zero"])
Eligible ==
    /\ s.pc = "Eligible"
    /\ IF ~Ready /\ Fault # run THEN Stop
       ELSE Move([s EXCEPT !.pc = "Validate",
                       !.original = IF Fault = "Clobber" THEN [Ordinary EXCEPT !.block = 0] ELSE @,
                       !.log = IF Fault = "LateInsert" THEN 0 ELSE 1])
Validate ==
    /\ s.pc = "Validate"
    /\ CASE run = "Interrupted" -> Move([s EXCEPT !.pc = "Restart"])
         [] run \in {"Stale","Discard"} /\ Fault # "Stale" ->
            Move([s EXCEPT !.pc = "Reuse", !.log = 0])
         [] OTHER -> Move([s EXCEPT !.pc = "Submit", !.calls = 1])
Submit ==
    /\ s.pc = "Submit"
    /\ CASE run = "Rejected" -> Move([s EXCEPT !.pc = "Reuse", !.log = 0])
         [] run \in {"Unknown","Malformed"} ->
              Move([s EXCEPT !.pc = "Restart", !.log = IF Fault = run THEN 0 ELSE @])
         [] Dispatched(TRUE,0,run # "NoDispatch",TRUE) \/ Fault = "NoDispatch" -> Reserve(1)
         [] OTHER -> Move([s EXCEPT !.pc = "Restart"])
\* A late cleanup for permit 1 cannot erase a second permit, even with
\* identical terms. A lost reply never reaches Reuse.
Reuse == s.pc = "Reuse" /\ Move([s EXCEPT !.pc = "Cleanup", !.log = 2])
Cleanup == s.pc = "Cleanup" /\
           Move([s EXCEPT !.pc = "Halt", !.log = IF Fault = "Discard" THEN 0 ELSE @])

Keep(row) == row
Ledger ==
    /\ s.pc = "Ledger"
    /\ IF run = "Refused"
       THEN Move([s EXCEPT !.pc = "Halt", !.free = @ + s.held, !.held = 0, !.row = "Refused"])
       ELSE LET callback == HandleResponse("Pending", "Paid", Keep, run # "NoCallback",
                                  run # "Trapped", FALSE)
                rolledBack == run \in {"Trapped","NoCallback"} /\ callback = "Pending"
            IN Move([s EXCEPT !.pc = "Restart",
                      !.free = IF Fault = "Release" THEN Gross ELSE @,
                      !.debit = IF run \in {"Absent","WrongOrdinal"} \/
                                   (rolledBack /\ Fault = "Rewind") THEN 0 ELSE Gross])
Restart ==
    /\ s.pc = "Restart"
    /\ Move([s EXCEPT !.pc = IF s.row = "Pending" THEN "Scan" ELSE "Halt",
                      !.sends = IF Fault = "Retry" THEN @ + 1 ELSE @])
Scan ==
    /\ s.pc = "Scan"
    /\ LET seen == (IF Fault = "Retained" THEN {} ELSE s.seen) \cup Fresh
           offer == Cardinality(seen) = 1 \/ (run \in {"Absent","Ambiguous"} /\ Fault = run)
       IN IF run \in Invalid /\ Fault # run THEN Stop
          ELSE Move([s EXCEPT !.seen = seen, !.tip = 1,
                     !.hint = IF offer THEN (IF 0 \in seen THEN 0 ELSE 1) ELSE -1,
                     !.pc = IF offer THEN "Approval" ELSE "Halt"])
Approval ==
    /\ s.pc = "Approval"
    /\ IF run = "Decline" /\ Fault # run THEN Stop
       ELSE Move([s EXCEPT !.approved = (run # "Decline"), !.pc = "Revalidate"])
Revalidate ==
    /\ s.pc = "Revalidate"
    /\ LET hint == IF run = "Hint" THEN 1-s.hint ELSE s.hint
           now == IF run = "NewMatch" THEN Matches \cup {2} ELSE Matches
           valid == run \notin {"Signer","Changed","Overlap"} /\ hint = s.hint /\ now = {hint}
       IN IF (valid \/ Fault = run)
          THEN Move([s EXCEPT !.pc = "Resolve", !.hint = hint, !.checks = @ + 1])
          ELSE Stop
\* The wallet does not know the registry-wide ordinal. Only the registry
\* can compare all memo bytes and confirm the ledger's actual debit.
Resolve ==
    /\ s.pc = "Resolve"
    /\ IF run = "LostBefore" THEN Move([s EXCEPT !.pc = "Inspect"])
       ELSE IF (s.row = "Pending" \/ Fault = "Replay") /\
               (CandidateOrdinal = Ordinal \/ Fault = "WrongOrdinal")
       THEN Move([s EXCEPT !.row = "Paid", !.held = 0, !.applied = @ + 1, !.paidAt = s.hint,
                      !.reply = IF run = "LostAfter" THEN "Missing" ELSE "Accepted",
                      !.pc = IF run = "Replay" /\ s.applied = 0 THEN "Resolve" ELSE "Inspect"])
       ELSE Move([s EXCEPT !.pc = "Inspect"])
Inspect ==
    /\ s.pc = "Inspect"
    /\ LET view == CASE run = "WrongBlock" -> 1-s.hint
                     [] run = "Unreadable" -> -1
                     [] OTHER -> s.paidAt
       IN Move([s EXCEPT !.pc = "Halt", !.observed = view,
                !.checks = IF Fault = "Resend" /\ run = "LostAfter" THEN @ + 1 ELSE @,
                !.confirmed = (view = s.hint \/ Fault = "TrustReply")])
Next == Enroll \/ AfterTip \/ Eligible \/ Validate \/ Submit \/ Reuse \/ Cleanup \/ Ledger \/
        Restart \/ Scan \/ Approval \/ Revalidate \/ Resolve \/ Inspect \/
        (s.pc = "Halt" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

ExitSafe ==
    /\ s.original = Ordinary
    /\ run = "PriorPending" => s.oldHeld = Gross /\ s.free = 0
    /\ run = "NoDispatch" => s.sends = 0 /\ s.row = "Missing"
    /\ run \in {"Trapped","NoCallback"} /\ s.pc = "Restart" =>
           s.debit = Gross /\ s.held = Gross /\ s.row = "Pending"
    /\ s.anchor => run \notin {"Legacy","LateEnrollment","ConcurrentEnrollment"}
    /\ s.calls \in 0..1 /\ s.sends \in 0..s.calls
    /\ run \in Blocked => s.log = 0 /\ s.calls = 0
    /\ run = "Legacy" => s.calls = 0 /\ s.log = 0
    /\ s.calls > 0 /\ run # "Rejected" => s.log = 1
    /\ s.pc = "Submit" => s.log = 1 /\ run \notin {"Stale","Discard","Interrupted"}
    /\ s.pc = "Halt" /\ run \in {"Rejected","Discard","Stale"} => s.log = 2
    /\ run = "Interrupted" /\ s.pc = "Halt" => s.log = 1 /\ s.calls = 0
    /\ s.row = "Pending" => s.free = 0 /\ s.held = Gross
    /\ s.row = "Refused" => s.free = Gross /\ s.held = 0 /\ s.log = 1
    /\ s.tip = 1 => s.seen = Matches /\ run \notin Invalid
    /\ s.hint # -1 => s.tip = 1 /\ Matches = {s.hint}
    /\ s.checks \in 0..1
    /\ s.checks > 0 => s.approved /\ run \notin Races /\ s.hint # -1
    /\ s.applied \in 0..1
    /\ s.row = "Paid" => s.applied = 1 /\ s.checks = 1 /\ CandidateOrdinal = Ordinal /\
            s.paidAt = s.hint /\ s.held = 0 /\ s.free = 0 /\ s.debit = Gross
    /\ s.confirmed => s.row = "Paid" /\ s.observed = s.hint /\ s.pc = "Halt"

Done(kind) == s.pc = "Halt" /\ kind = run
Held(kind) == Done(kind) /\ s.row = "Pending" /\ s.held = Gross
NeverPaid == ~(Done("Paid") /\ s.confirmed /\ s.sends = 1 /\ Gross-Fee = 9)
NeverZero == ~(Done("Zero") /\ s.paidAt = 0 /\ s.confirmed /\ ~s.anchor)
NeverLegacy == ~(Done("Legacy") /\ s.confirmed /\ s.sends = 0)
NeverNoDispatch == ~(Done("NoDispatch") /\ s.sends = 0 /\ s.log = 1)
NeverTrap == ~(Done("Trapped") /\ s.debit = Gross /\ s.confirmed /\ s.sends = 1)
NeverCallback == ~(Done("NoCallback") /\ s.debit = Gross /\ s.confirmed /\ s.sends = 1)
NeverLate == ~Done("LateEnrollment")
NeverRaced == ~Done("ConcurrentEnrollment")
NeverPrior == ~(Done("PriorPending") /\ s.calls = 0)
NeverBlocked == ~(Done("Cooldown") /\ s.calls = 0)
NeverDiscard == ~(Done("Discard") /\ s.log = 2)
NeverRejected == ~(Done("Rejected") /\ s.log = 2)
NeverMalformed == ~(Done("Malformed") /\ s.log = 1)
NeverInterrupted == ~(Done("Interrupted") /\ s.log = 1 /\ s.calls = 0)
NeverUnknown == ~(Done("Unknown") /\ s.log = 1 /\ s.calls = 1)
NeverRefused == ~(Done("Refused") /\ s.free = Gross /\ s.held = 0 /\ s.log = 1)
NeverLane == ~(Held("Lane") /\ s.tip = -1)
NeverGap == ~(Held("Gap") /\ s.tip = -1)
NeverUncertified == ~(Held("Uncertified") /\ s.tip = -1)
NeverAbsent == ~(Held("Absent") /\ s.seen = {} /\ s.checks = 0)
NeverAmbiguous == ~(Held("Ambiguous") /\ s.seen = {0,1} /\ s.checks = 0)
NeverRetained == ~(Held("Retained") /\ s.seen = {0,1} /\ s.checks = 0)
NeverDecline == ~(Held("Decline") /\ s.checks = 0)
NeverChanged == ~(Held("Changed") /\ s.checks = 0)
NeverOverlap == ~(Held("Overlap") /\ s.checks = 0)
NeverNewMatch == ~(Held("NewMatch") /\ s.checks = 0)
NeverWrongOrdinal == ~(Held("WrongOrdinal") /\ s.checks = 1 /\ s.applied = 0)
NeverLostBefore == ~(Held("LostBefore") /\ s.checks = 1 /\ ~s.confirmed)
NeverLostAfter == ~(Done("LostAfter") /\ s.confirmed /\ s.checks = 1 /\ s.reply = "Missing")
NeverWrongBlock == ~(Done("WrongBlock") /\ s.applied = 1 /\ ~s.confirmed)
NeverUnreadable == ~(Done("Unreadable") /\ s.applied = 1 /\ ~s.confirmed)
NeverReplay == ~(Done("Replay") /\ s.applied = 1 /\ s.confirmed)
=============================================================================
