----------------------------- MODULE Lookup -------------------------------
EXTENDS Integers, FiniteSets

CONSTANT Fault
VARIABLES lane, scenario, resumed, s
vars == <<lane, scenario, resumed, s>>

Lanes == {"Pair", "Foreign", "Renewal"}
Bindings == {"Owner", "Ledger", "Pool", "Generation", "Lane", "Request",
             "Network", "Terms"}
Breaks == {"Gap", "Anchor", "Uncertified", "Link"}
Races == {"Signer", "Stale", "Hint", "NewMatch"}
Scenarios == Bindings \cup Breaks \cup Races \cup
    {"Clean", "Second", "Miss", "Many", "Near", "Decline", "Interrupted",
     "Lost", "LostAfter", "LostWrongStatus", "PoolMismatch", "PoolRace", "Sent",
     "Status", "Unreadable", "VerifyRejected", "VerifyLost", "VerifyStale"}

\* Opaque labels for identity, approved terms and pinned trust domain.
Key == [owner |-> 1, ledger |-> IF lane = "Foreign" THEN 2 ELSE 1,
        pool |-> 1, gen |-> 1, laneId |-> lane, request |-> 1,
        network |-> 1, terms |-> 1]
Saved == CASE scenario = "Owner" -> [Key EXCEPT !.owner = 2]
           [] scenario = "Ledger" -> [Key EXCEPT !.ledger = 3]
           [] scenario = "Pool" -> [Key EXCEPT !.pool = 2]
           [] scenario = "Generation" -> [Key EXCEPT !.gen = 2]
           [] scenario = "Lane" -> [Key EXCEPT !.laneId = "Other"]
           [] scenario = "Request" -> [Key EXCEPT !.request = 2]
           [] scenario = "Network" -> [Key EXCEPT !.network = 2]
           [] scenario = "Terms" -> [Key EXCEPT !.terms = 2]
           [] OTHER -> Key

\* Two single-block pages. The genesis checkpoint precedes index zero.
\* A near-match differs in the public transfer projection. Private fields
\* such as the exact physical memo slot are checked only by the pool.
Projection(i) ==
    IF scenario = "Near" THEN [Key EXCEPT !.terms = 2]
    ELSE IF scenario = "Many" \/ (scenario = "Second" /\ i = 1) \/
        (scenario \notin {"Miss", "Second"} /\ i = 0) THEN Key
    ELSE [Key EXCEPT !.request = 3]
Visible == {i \in 0..1 : Projection(i) = Key}
TrueMatch(i) == i \in Visible /\ scenario # "PoolMismatch"
Complete == scenario \notin Breaks /\ Key = Saved
Observe(i) == Projection(i) = Key \/ (Fault = "Near" /\ scenario = "Near")

PriorTip == IF resumed THEN 0 ELSE -1
PriorSeen == IF resumed THEN Visible \cap {0} ELSE {}
Eligible == scenario # "Sent"
Init ==
    /\ lane \in Lanes
    /\ scenario \in Scenarios
    /\ lane # "Renewal" => scenario \notin {"VerifyRejected", "VerifyStale", "VerifyLost"}
    /\ resumed \in BOOLEAN
    /\ s = [pc |-> "Read", anchor |-> PriorTip, seen |-> PriorSeen, hint |-> -1,
            page |-> {}, verifyConsent |-> FALSE, checks |-> 0,
            verified |-> FALSE, status |-> -1,
            consent |-> FALSE, calls |-> 0, payments |-> 0, applied |-> FALSE,
            visiblePaid |-> FALSE, restarted |-> FALSE]
Move(r) == s' = r /\ UNCHANGED <<lane, scenario, resumed>>
Hold == Move([s EXCEPT !.pc = "Held"])
\* Read backwards into a private buffer. Resume only from a prior complete
\* checkpoint, preserving its previously saved matches even on failure.
Read ==
    /\ s.pc = "Read"
    /\ IF (Key = Saved \/ (scenario \in Bindings /\ Fault = scenario)) /\
          (Eligible \/ Fault = "Sent")
       THEN Move([s EXCEPT !.pc = "Finish", !.page = IF Observe(1) THEN {1} ELSE {}])
       ELSE Hold

Finish ==
    /\ s.pc = "Finish"
    /\ LET first == IF resumed THEN (IF Fault = "Forget" THEN {} ELSE s.seen)
                    ELSE IF Observe(0) THEN {0} ELSE {}
           seen == first \cup s.page
           valid == (scenario # "Gap" \/ Fault = "Gap") /\
                    (scenario # "Uncertified" \/ Fault = "Uncertified") /\
                    (scenario # "Anchor" \/ Fault = "Anchor") /\
                    (scenario # "Link" \/ Fault = "Link")
       IN IF ~valid THEN Move([s EXCEPT !.pc = "Held", !.page = {}])
          ELSE IF Cardinality(seen) = 1 \/
                  (Fault = "Empty" /\ seen = {}) \/
                  (Fault = "Many" /\ Cardinality(seen) > 1)
               THEN Move([s EXCEPT !.pc = IF lane = "Renewal" THEN "VerifyReview"
                                          ELSE "Review",
                                   !.anchor = 1, !.seen = seen,
                                   !.hint = IF 1 \in seen THEN 1 ELSE 0])
               ELSE Move([s EXCEPT !.pc = "Held", !.anchor = 1, !.seen = seen])

\* The renewal wallet requests separate approvals for verify and settle.
\* No approval to verify authorizes settlement, even for the same block.
VerifyReview ==
    /\ s.pc = "VerifyReview"
    /\ IF scenario = "VerifyRejected" /\ Fault # "VerifyConsent" THEN Hold
       ELSE Move([s EXCEPT !.pc = "Verify", !.verifyConsent = (scenario # "VerifyRejected")])
Verify ==
    /\ s.pc = "Verify"
    /\ IF scenario = "VerifyStale" /\ Fault # "VerifyStale" THEN Hold
       ELSE Move([s EXCEPT !.pc = "VerifyReply", !.checks = @ + 1])
VerifyReply ==
    /\ s.pc = "VerifyReply"
    /\ LET ok == TrueMatch(s.hint) /\ scenario # "VerifyLost"
       IN Move([s EXCEPT !.pc = IF ok \/ Fault = "SkipVerify" THEN "Review" ELSE "Held",
                         !.verified = ok])

Review ==
    /\ s.pc = "Review"
    /\ IF scenario = "Decline" /\ Fault # "Consent" THEN Hold
       ELSE Move([s EXCEPT !.pc = "Check", !.consent = (scenario # "Decline")])

\* Journal the reconcile intent before the call. A restart is read-only.
Check ==
    /\ s.pc = "Check"
    /\ LET signer == IF scenario = "Signer" THEN 2 ELSE Key.owner
           row == IF scenario = "Stale" THEN [Key EXCEPT !.request = 2] ELSE Key
           offered == IF scenario = "Hint" THEN 1 - s.hint ELSE s.hint
           \* A newly appended receipt can spoil uniqueness during approval.
           refreshed == IF scenario = "NewMatch" THEN Visible \cup {2} ELSE Visible
       IN IF (signer = Key.owner \/ Fault = "Signer") /\
             (row = Key \/ Fault = "Stale") /\
             (refreshed = {s.hint} \/ Fault = "NewMatch") /\
             (offered = s.hint \/ Fault = "Hint")
          THEN Move([s EXCEPT !.pc = "Journal", !.hint = offered])
          ELSE Hold
Dispatch ==
    /\ s.pc = "Journal"
    /\ IF scenario = "Interrupted" THEN Move([s EXCEPT !.pc = "Restart"])
       ELSE Move([s EXCEPT !.pc = "Await", !.calls = @ + 1])
Resolve ==
    /\ s.pc = "Await"
    /\ LET verified == (TrueMatch(s.hint) \/ Fault = "TrustHint") /\
                       (scenario # "PoolRace" \/ Fault = "PoolRace")
           lost == scenario \in {"Lost", "LostAfter", "LostWrongStatus"}
           applied == verified /\ scenario # "Lost"
       IN Move([s EXCEPT !.pc = IF lost THEN "Restart" ELSE "Inspect",
                         !.applied = applied, !.visiblePaid = (lost /\ Fault = "AssumePaid")])
Restart ==
    /\ s.pc = "Restart"
    /\ Move([s EXCEPT !.restarted = TRUE, !.pc = "Inspect",
                      !.calls = IF Fault = "Retry" THEN @ + 1 ELSE @,
                      !.payments = IF Fault = "Resend" THEN @ + 1 ELSE @])
Inspect ==
    /\ s.pc = "Inspect"
    /\ LET status == IF ~s.applied \/ scenario = "Unreadable" THEN -1
                     ELSE IF scenario \in {"Status", "LostWrongStatus"} THEN 1 - s.hint
                     ELSE s.hint
           paid == status = s.hint \/ (Fault = "TrustReply" /\ s.applied) \/
                   (Fault = "ForgetHint" /\ s.restarted /\ status # -1)
       IN Move([s EXCEPT !.pc = IF paid THEN "Done" ELSE "Held",
                         !.status = status, !.visiblePaid = paid])
Next == Read \/ Finish \/ VerifyReview \/ Verify \/ VerifyReply \/ Review \/
        Check \/ Dispatch \/ Resolve \/ Restart \/ Inspect \/
        (s.pc \in {"Held", "Done"} /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

LookupSafe ==
    /\ s.anchor \in {PriorTip, 1}
    /\ s.anchor = PriorTip => s.seen = PriorSeen
    /\ s.anchor = 1 => Eligible /\ Complete /\ s.seen = Visible
    /\ s.hint # -1 => s.anchor = 1 /\ Visible = {s.hint}
    /\ s.payments = 0
    /\ s.checks \in 0..1
    /\ s.checks > 0 => lane = "Renewal" /\ s.verifyConsent /\ s.hint # -1 /\
                        scenario # "VerifyStale"
    /\ s.verified => s.checks = 1 /\ TrueMatch(s.hint) /\ scenario # "VerifyLost"
    /\ lane = "Renewal" /\ s.calls > 0 => s.verified
    /\ s.calls \in 0..1
    /\ s.calls > 0 => s.consent /\ s.hint # -1 /\ scenario \notin Races /\
                       scenario # "Interrupted"
    /\ s.applied => s.calls = 1 /\ TrueMatch(s.hint) /\
                     scenario \notin {"PoolRace", "Lost"}
    /\ s.visiblePaid => s.applied /\ s.pc = "Done" /\ s.status = s.hint
    /\ s.pc = "Done" => s.visiblePaid
    /\ s.pc = "Held" => ~s.applied \/ scenario \in {"Status", "Unreadable", "LostWrongStatus"}

NeverPairZero == ~(lane = "Pair" /\ s.visiblePaid /\ s.hint = 0)
NeverForeignZero == ~(lane = "Foreign" /\ s.visiblePaid /\ s.hint = 0)
NeverRenewalZero == ~(lane = "Renewal" /\ s.visiblePaid /\ s.hint = 0)
NeverSecond == ~(s.visiblePaid /\ s.hint = 1)
Blocked(reason) == scenario = reason /\ s.pc = "Held" /\ s.calls = 0
NeverEmpty == ~Blocked("Miss")
NeverMany == ~Blocked("Many")
NeverNear == ~Blocked("Near")
NeverGap == ~(Blocked("Gap") /\ s.anchor = -1)
NeverFork == ~Blocked("Anchor")
NeverGeneration == ~Blocked("Generation")
NeverDecline == ~Blocked("Decline")
NeverSigner == ~Blocked("Signer")
NeverStale == ~Blocked("Stale")
NeverChangedAfterVerify == ~(s.verified /\ Blocked("Stale"))
NeverHint == ~Blocked("Hint")
NeverNewMatch == ~Blocked("NewMatch")
NeverMismatch == ~(scenario = "PoolMismatch" /\ s.pc = "Held" /\ s.calls = 1)
NeverPoolRace == ~(scenario = "PoolRace" /\ s.pc = "Held" /\ s.calls = 1)
NeverInterrupted == ~(Blocked("Interrupted") /\ s.restarted)
NeverLost == ~(scenario = "Lost" /\ s.restarted /\ s.pc = "Held")
NeverRecovered == ~(scenario = "LostAfter" /\ s.restarted /\ s.visiblePaid)
NeverRestartMismatch == ~(scenario = "LostWrongStatus" /\ s.restarted /\ s.pc = "Held")
NeverPrior == ~(s.visiblePaid /\ resumed /\ s.hint = 0)
NeverCombined == ~(Blocked("Many") /\ resumed /\ s.seen = {0, 1})
NeverRetained == ~(Blocked("Gap") /\ resumed /\ s.anchor = 0 /\ s.seen = {0})
NeverSentRenewal == ~(Blocked("Sent") /\ lane = "Renewal")
NeverSentReturn == ~(Blocked("Sent") /\ lane # "Renewal")
NeverVerifyDecline == ~(lane = "Renewal" /\ Blocked("VerifyRejected") /\ s.checks = 0)
NeverVerifyStale == ~(lane = "Renewal" /\ Blocked("VerifyStale") /\ s.checks = 0)
NeverVerifyLost == ~(Blocked("VerifyLost") /\ s.checks = 1)
NeverVerifyOnly == ~(Blocked("Decline") /\ s.verified)
NeverWrongStatus == ~(scenario = "Status" /\ s.pc = "Held" /\ s.applied)
NeverUnreadable == ~(scenario = "Unreadable" /\ s.pc = "Held" /\ s.applied)
=============================================================================
