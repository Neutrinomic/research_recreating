------------------------------ MODULE VoteRoom ------------------------------
EXTENDS ICRules, FiniteSets, Integers
CONSTANT SkipVoteSlots
VARIABLES proposals, written, reserved, event
vars == <<proposals, written, reserved, event>>

\* Three seats including an automatic Yes in the final page. Two proposals
\* may overlap once the first builder publishes. Quota includes two slots of
\* priority headroom. Outstanding commitments are protected even from exits.
Ids == 1..2
Voters == 2..3
Limit == 14
Ordinary == Limit - 2
\* Motion 0, fee change 1, grant or upgrade 2. This projection ends at
\* the decision and leaves an adopted mandate protected while others vote.
Empty == [stage |-> "Idle", pages |-> 0, direct |-> {}, copied |-> {}, mandate |-> 0]
Init ==
    /\ proposals = [i \in Ids |-> Empty]
    /\ written = 0 /\ reserved = 0 /\ event = "Initial"

\* One recorded Store decision. A refused prepare preserves every owner.
\* A failed reserved dispatch would be visible as a safety failure.
Record(next,delta,ceiling,kind) ==
    LET total == written + 1 + reserved + delta
        ok == total <= ceiling /\ reserved + delta >= 0
    IN /\ proposals' = Commit(proposals,next,ok,TRUE)
       /\ written' = Commit(written,written+1,ok,TRUE)
       /\ reserved' = Commit(reserved,reserved+delta,ok,TRUE)
       /\ event' = IF ok THEN kind ELSE
             IF kind \in {"Propose","Ordinary","Priority"} THEN "Refused"
             ELSE "LostRight"

Start(i) ==
    /\ proposals[i].stage = "Idle"
    /\ \A j \in Ids : proposals[j].stage # "Building"
    /\ \E m \in 0..2 :
        Record([proposals EXCEPT ![i].stage = "Building", ![i].pages = 2, ![i].mandate = m],
               2 + 1 + m + (IF SkipVoteSlots THEN 0 ELSE 2),Ordinary,"Propose")

Scan(i) ==
    LET p == proposals[i]
        stage == IF p.pages = 1 THEN "Open" ELSE "Building"
    IN /\ p.stage = "Building"
       /\ Record([proposals EXCEPT ![i].stage = stage, ![i].pages = @-1],
                 -1,Limit,"Scan")

\* A copied vote needs no separate record. Keep the spare until closure.
Vote(i,v) ==
    LET p == proposals[i]
        free == Voters \ (p.direct \cup p.copied)
    IN /\ p.stage = "Open" /\ v \in free
       /\ \E copy \in (IF p.mandate = 0 THEN SUBSET (free \ {v}) ELSE {{}}) :
           Record([proposals EXCEPT ![i].direct = @ \cup {v},
                                    ![i].copied = @ \cup copy],
                  -1,Limit,IF copy = {} THEN "Vote" ELSE "Copy")

\* Motions may close early. Cancellation and rejection release everything.
\* Adoption of a critical action retains only the execution reservation.
\* The ballot outcome itself is abstract. Adoption requires a second vote.
Finish(i) ==
    LET p == proposals[i]
        release == p.pages + 3 + p.mandate - Cardinality(p.direct)
        done == [proposals EXCEPT ![i].stage = "Done", ![i].pages = 0]
    IN \/ /\ p.stage = "Building"
          /\ Record(done,-release,Limit,"Cancel")
       \/ /\ p.stage = "Open"
          /\ Record(done,-release,Limit,"Deadline")
       \/ /\ p.stage = "Open" /\ p.mandate > 0 /\ p.direct # {}
          /\ Record([done EXCEPT ![i].stage = "Adopted"],p.mandate-release,Limit,"Adopted")
       \/ /\ p.mandate = 0
          /\ ((p.stage = "Building" /\ p.pages = 1)
              \/ (p.stage = "Open" /\ (p.direct \cup p.copied) # Voters))
          /\ Record(done,-release,Limit,"Early")

Next == \/ \E i \in Ids : Start(i) \/ Scan(i) \/ Finish(i) \/ (\E v \in Voters : Vote(i,v))
        \/ Record(proposals,0,Ordinary,"Ordinary")
        \/ Record(proposals,0,Limit,"Priority")
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Count all remaining seats from the ballot view independently of log deltas.
Due(p) == CASE p.stage \in {"Open","Building"}
                  -> p.pages + Cardinality(Voters \ p.direct) + 1 + p.mandate
            [] p.stage = "Adopted" -> p.mandate
            [] OTHER -> 0
VoteRoom ==
    /\ event # "LostRight"
    /\ written + reserved <= Limit /\ reserved >= 0
    /\ reserved = Due(proposals[1]) + Due(proposals[2])

NeverFullVote == ~(written + reserved = Limit /\ event = "Vote" /\ reserved > 0)
NeverConcurrent == ~(proposals[1].stage = "Open" /\ proposals[2].stage = "Open")
NeverCancel == event # "Cancel"
NeverEarly == event # "Early"
NeverRefused == event # "Refused"
NeverCopy == event # "Copy"
NeverFullTurnout == ~(written = Limit /\ event = "Deadline" /\ proposals[1].direct = Voters)
NeverHeldApproval == ~(written + reserved = Limit /\ event = "Adopted" /\ reserved = 2)
=============================================================================
