--------------------------- MODULE MotionKey ---------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES role, poll, seat, event
vars == <<role,poll,seat,event>>

\* One active neuron, two possible signing keys, an open proposal and a
\* frozen two-edge chain. Neither authority nor its revision is snapshotted
\* with power. Abstract time to admit an old roll during disbursement,
\* even though the usual minimum lock outlasts the voting window.
None == "None"
Holder == "Member"
Signer == "Key"
Keys == {Signer,"Spare"}
Choices == {"Yes","No"}
EmptyBallot == [vote |-> None, first |-> None, nextHop |-> None, writes |-> 0]
Init ==
    /\ role = [key |-> None, rev |-> 0, reserved |-> 0, lastOldPoll |-> 0]
    /\ poll \in {[id |-> 1, motion |-> m, open |-> TRUE] : m \in BOOLEAN}
    /\ seat = [life |-> "Active", ballot |-> EmptyBallot]
    /\ event = "Initial"

Active == seat.life \in {"Active","Restaked"}
Refuse(reason) == event' = reason /\ UNCHANGED <<role,poll,seat>>
OwnerAccess(actor) ==
    actor = Holder \/ (Fault = "Widen" /\ role.key = actor)
\* Probe authorization only. The effects of proposals and ledger actions
\* are outside the projection. No delegated update can invoke them.
OwnerOnly(actor) ==
    IF ~OwnerAccess(actor) THEN Refuse("MemberOnly")
    ELSE /\ UNCHANGED <<role,poll,seat>>
         /\ event' = IF actor = Holder THEN "Authorized" ELSE "BadAccess"
ChangeKey(actor,expected,k) ==
    /\ (role.rev < 3 \/ k = None) /\ k # role.key
    /\ IF ~OwnerAccess(actor) THEN Refuse("NotOwner")
       ELSE IF ~Active /\ k # None THEN Refuse("Inactive")
       ELSE IF expected # role.rev /\ Fault # "Stale" THEN Refuse("Stale")
       ELSE \E ok \in BOOLEAN :
          LET next == [role EXCEPT !.key = k, !.rev = @ + 1,
                         !.reserved = IF k = None THEN 0 ELSE 1]
          IN /\ role' = IC!Commit(role,next,ok,TRUE)
             /\ UNCHANGED <<poll,seat>>
             /\ event' = IF ~ok THEN "Trap"
                         ELSE IF actor # Holder \/ expected # role.rev THEN "BadEdit"
                         ELSE IF k = None THEN "Revoked"
                         ELSE IF role.key # None THEN "Rotated" ELSE "Granted"

\* The voter and its direct follower use the immutable slots of the same
\* roll. The second follower cannot be reached by copying a copied vote.
Cast(actor,expected,v) ==
    LET b == seat.ballot
        delegated == actor \in Keys
        valid == Active /\ role.key = actor /\ expected = role.rev
        permitted == valid /\ poll.motion /\ poll.id > role.lastOldPoll
    IN IF ~poll.open THEN Refuse("Closed")
       ELSE IF delegated /\ ~valid THEN
          Refuse(IF role.key = actor /\ Active THEN "OldRequest" ELSE "NoAuthority")
       ELSE IF delegated /\ ~poll.motion /\ Fault # "Critical" THEN Refuse("Critical")
       ELSE IF delegated /\ poll.id <= role.lastOldPoll /\ Fault # "OldRoll"
            THEN Refuse("OldRoll")
       ELSE IF b.vote # None /\ Fault # "Overwrite"
            THEN Refuse(IF delegated THEN "KeyTooLate" ELSE "OwnerTooLate")
       ELSE \E ok \in BOOLEAN :
           LET copy == poll.motion /\ b.first = None
               voted == [b EXCEPT !.vote = v, !.writes = @ + 1,
                                  !.first = IF copy THEN v ELSE @]
           IN /\ seat' = IC!Commit(seat,[seat EXCEPT !.ballot = voted],ok,TRUE)
              /\ UNCHANGED <<role,poll>>
              /\ event' = IF ~ok THEN "Trap"
                          ELSE IF ~delegated THEN "OwnerVote"
                          ELSE IF ~permitted THEN "BadVote" ELSE "KeyVote"
FollowerFirst ==
    /\ poll.open /\ seat.ballot.first = None
    /\ seat' = [seat EXCEPT !.ballot.first = "No"]
    /\ UNCHANGED <<role,poll>> /\ event' = "FollowerFirst"
Close ==
    /\ poll.open /\ poll' = [poll EXCEPT !.open = FALSE]
    /\ UNCHANGED <<seat,role>> /\ event' = "ClosedPoll"

\* A settlement (including if no key exists) must invalidate all stale
\* grant and vote requests. Keep the revision and the old roll boundary.
BeginExit ==
    /\ seat.life = "Active"
    /\ seat' = [seat EXCEPT !.life = "Waiting"]
    /\ UNCHANGED <<role,poll>> /\ event' = "Held"
FinishExit ==
    /\ seat.life = "Waiting"
    /\ \E ok \in BOOLEAN :
          LET cleared == [key |-> None, rev |-> role.rev + 1,
                          reserved |-> 0, lastOldPoll |-> poll.id]
              after == IF Fault = "Inherit" THEN [cleared EXCEPT !.key = role.key,
                                                        !.reserved = role.reserved] ELSE cleared
          IN /\ role' = IC!Commit(role,after,ok,TRUE)
             /\ seat' = IC!Commit(seat,[seat EXCEPT !.life = "Empty"],ok,TRUE)
             /\ event' = IF ok THEN "Exited" ELSE "Trap"
             /\ UNCHANGED poll
Restake ==
    /\ seat.life = "Empty"
    /\ seat' = [seat EXCEPT !.life = "Restaked"]
    /\ UNCHANGED <<role,poll>> /\ event' = "Rejoined"
NewPoll ==
    /\ seat.life = "Restaked" /\ poll.id = 1 /\ ~poll.open
    /\ poll' = [id |-> 2, motion |-> TRUE, open |-> TRUE]
    /\ seat' = [seat EXCEPT !.ballot = EmptyBallot]
    /\ UNCHANGED role /\ event' = "NewMotion"

Next ==
    \/ \E actor \in Keys \cup {Holder}, expected \in {role.rev,0,1} :
           \/ \E k \in Keys \cup {None} : ChangeKey(actor,expected,k)
           \/ \E v \in Choices : Cast(actor,expected,v)
    \/ \E actor \in Keys \cup {Holder} : OwnerOnly(actor)
    \/ FollowerFirst \/ Close \/ BeginExit \/ FinishExit \/ Restake \/ NewPoll
    \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

MotionKeySafe ==
    /\ event \notin {"BadEdit","BadVote","BadAccess"}
    /\ seat.ballot.writes <= 1 /\ seat.ballot.nextHop = None
    /\ role.reserved = IF role.key = None THEN 0 ELSE 1
    /\ (seat.life = "Empty" => role.key = None)
    /\ (seat.life \in {"Empty","Restaked"} => role.lastOldPoll = 1 /\ role.rev > 0)

NeverKeyVote == ~(event = "KeyVote" /\ seat.ballot.vote = "Yes" /\ seat.ballot.first = "Yes")
NeverPriorVote == ~(event = "KeyVote" /\ seat.ballot.vote = "Yes" /\ seat.ballot.first = "No")
NeverOwnerFirst == ~(event = "OwnerVote" /\ role.key = Signer /\ poll.motion)
NeverSecond == ~(event = "OwnerTooLate" /\ role.key = Signer /\ seat.ballot.vote = "Yes")
NeverChanged == ~(event = "Rotated" /\ role.reserved = 1)
NeverHeldRevoke == ~(event = "Revoked" /\ seat.life = "Waiting" /\ role.reserved = 0)
NeverStaleKey == ~(event = "OldRequest" /\ role.rev = 3 /\ seat.life = "Active")
NeverStale == ~(event = "Stale" /\ role.key = None /\ role.rev = 2)
NeverRevoked == ~(event = "NoAuthority" /\ role.key = None /\ role.rev = 2 /\ Active /\ poll.open)
NeverCritical == ~(event = "Critical" /\ role.key = Signer /\ seat.ballot.vote = None)
NeverOwnerOnly == ~(event = "MemberOnly" /\ role.key = Signer)
NeverManager == ~(event = "NotOwner" /\ role.key = Signer)
NeverExit == ~(event = "Exited" /\ role.rev = 2 /\ role.key = None)
NeverOld == ~(event = "OldRoll" /\ seat.life = "Restaked" /\ seat.ballot.vote = None)
NeverRenewed == ~(event = "KeyVote" /\ seat.life = "Restaked" /\ poll.id = 2)
NeverTrapped == ~(event = "Trap" /\ seat.life = "Waiting" /\ role.key = Signer)
=========================================================================
