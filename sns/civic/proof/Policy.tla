----------------------------- MODULE Policy -----------------------------
EXTENDS ICRules, ICClock, FiniteSets
CONSTANT IgnoreRevision, InclusiveExpiry, Reprice, ShortDelay
VARIABLES launch, clock, policy, proposals, seen, refused, motion
vars == <<launch, clock, policy, proposals, seen, refused, motion>>
Ids == 1..3
\* Two competing fee changes and a rejected one. A decision is supplied
\* internally by the ballot reducer, never by the person advancing a job.
Terms(id) == [newFee |-> id+1, adopted |-> id # 3]
today == Now(clock,"governance")
Day == 86400
Expiry == 8*Day
Times == {0, Day-1, Day, 2*Day, Expiry-1, Expiry}
Empty == [phase |-> "Absent", revision |-> 0, agreed |-> 0,
          held |-> 0, charged |-> 0, closedAtRevision |-> 0]

Init ==
    /\ launch = "Pending" /\ clock = Start({"governance"},0)
    /\ policy = [fee |-> 1, revision |-> 0, changedAt |-> 0]
    /\ proposals = [i \in Ids |-> "Absent"]
    /\ seen = {} /\ refused = "None" /\ motion = Empty

Resolve ==
    /\ launch = "Pending" /\ launch' \in {"Live","Aborted"}
    /\ UNCHANGED <<clock, policy, proposals, seen, refused, motion>>

Tick ==
    /\ \E t \in Times : today < t /\ clock' = Advance(clock,"governance",t)
    /\ UNCHANGED <<launch, policy, proposals, seen, refused, motion>>

Deny(reason) ==
    /\ refused' = reason
    /\ UNCHANGED <<launch, clock, policy, proposals, seen, motion>>

\* All three proposals bind revision zero at submission. Abstract away
\* voting duration. Here second zero means the time of the decisions.
Decide(i) ==
    /\ today = 0 /\ proposals[i] = "Absent"
    /\ IF launch # "Live" THEN Deny("Inactive")
       ELSE /\ proposals' = [proposals EXCEPT ![i] = IF Terms(i).adopted THEN "Queued" ELSE "Rejected"]
            /\ UNCHANGED <<launch, clock, policy, seen, refused, motion>>

Execute(i) ==
    IF proposals[i] = "Done" THEN Deny("AlreadyExecuted")
    ELSE IF proposals[i] = "Rejected" THEN Deny("Rejected")
    ELSE IF proposals[i] # "Queued" THEN Deny("NotQueued")
    ELSE IF today < (IF ShortDelay THEN Day-1 ELSE Day) THEN Deny("TooSoon")
    ELSE IF today >= Expiry /\ ~(InclusiveExpiry /\ today = Expiry) THEN Deny("Expired")
    ELSE IF ~IgnoreRevision /\ policy.revision # 0 THEN Deny("Stale")
    ELSE /\ UNCHANGED <<launch, clock, refused, motion>>
         /\ \E ok \in BOOLEAN :
           /\ policy' = Commit(policy,[fee |-> Terms(i).newFee, revision |-> policy.revision+1,
                                       changedAt |-> today],ok,TRUE)
           /\ seen' = Commit(seen,seen \cup {i},ok,TRUE)
           /\ proposals' = Commit(proposals,[proposals EXCEPT ![i] = "Done"],ok,TRUE)

\* A different member can have an ordinary motion in progress while fees
\* change. Capture the policy revision independently of the actual hold.
\* Ballot outcomes (including an early motion decision) are trusted inputs.
File ==
    /\ launch = "Live" /\ motion.phase = "Absent"
    /\ motion' = [Empty EXCEPT !.phase = "Open", !.revision = policy.revision,
                               !.agreed = policy.fee, !.held = policy.fee]
    /\ UNCHANGED <<launch, clock, policy, proposals, seen, refused>>

Close(outcome) ==
    /\ motion.phase = "Open"
    /\ LET cost == IF Reprice THEN policy.fee ELSE motion.agreed
       IN motion' = [motion EXCEPT !.phase = outcome, !.held = 0,
                                  !.closedAtRevision = policy.revision,
                                  !.charged = IF outcome = "Rejected" THEN cost ELSE 0]
    /\ UNCHANGED <<launch, clock, policy, proposals, seen, refused>>

\* A refusal is observational. Resume from the unchanged business state.
Next == \/ /\ refused = "None"
           /\ (Resolve \/ Tick \/ (\E i \in Ids : Decide(i) \/ Execute(i))
               \/ File \/ Close("Adopted") \/ Close("Rejected"))
        \/ /\ refused # "None" /\ Deny("None")
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

MotionSafe ==
    IF motion.phase = "Absent" THEN motion = Empty
    ELSE LET original == IF motion.revision = 0 THEN 1 ELSE policy.fee
         IN /\ launch = "Live" /\ motion.revision <= policy.revision
            /\ motion.agreed = original
            /\ motion.held = (IF motion.phase = "Open" THEN original ELSE 0)
            /\ motion.charged = (IF motion.phase = "Rejected" THEN original ELSE 0)

PolicySafe ==
    /\ policy.revision = Cardinality(seen) /\ policy.revision <= 1
    /\ (seen = {} => policy.fee = 1 /\ policy.changedAt = 0)
    /\ seen = {i \in Ids : proposals[i] = "Done"}
    /\ (launch # "Live" => \A i \in Ids : proposals[i] = "Absent")
    /\ \A i \in seen : Terms(i).adopted /\ policy.fee = Terms(i).newFee
                    /\ Day <= policy.changedAt /\ policy.changedAt < 8*Day /\ policy.changedAt <= today
    /\ MotionSafe

NeverChanged == seen = {}
NeverStale == refused # "Stale"
NeverInactive == ~(launch = "Aborted" /\ refused = "Inactive")
NeverExpired == ~(refused = "Expired" /\ today = Expiry /\ seen = {})
NeverRejected == ~(proposals[3] = "Rejected" /\ refused = "Rejected" /\ seen = {})
NeverEarly == ~(refused = "TooSoon" /\ today = Day-1)
NeverFirst == policy.changedAt # Day
NeverLast == policy.changedAt # Expiry-1
NeverReplay == refused # "AlreadyExecuted"
OldHold == motion.revision = 0 /\ policy.revision = 1
NeverHeld == ~(OldHold /\ motion.phase = "Open" /\ motion.held = 1)
NeverOriginalFee == ~(OldHold /\ motion.charged = 1 /\ motion.closedAtRevision = 1)
NeverNewFee == ~(motion.revision = 1 /\ motion.held = policy.fee)
NeverReturned == ~(OldHold /\ motion.phase = "Adopted" /\ motion.closedAtRevision = 1
                   /\ motion.held = 0 /\ motion.charged = 0)
=============================================================================
