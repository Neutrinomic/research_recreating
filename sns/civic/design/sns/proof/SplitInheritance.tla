-------------------------- MODULE SplitInheritance --------------------------
EXTENDS Integers
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES b, seats, links, writes, event
vars == <<b,seats,links,writes,event>>

\* Companion to NeuronSplit. One extra signer has a scoped permission on
\* the parent. The primary owner can revoke even while the ledger is silent.
\* A zero child revision means no inherited signer. Parent revisions 1 and
\* 3 name the SAME signer, with revocation at revision 2 between them.
P == 1
C == 2
Primary == "Alice"
Key == "Bob"
OwnerRights == {<<Primary,"Motion">>, <<Primary,"Split">>, <<Primary,"Disburse">>}
WithSigner == OwnerRights \cup {<<Key,"Motion">>}
Original(autoStake) == [owner |-> Primary, delay |-> 2, since |-> 7, auto |-> autoStake,
             fees |-> 1, earned |-> 3, staked |-> 2, inbound |-> {89}]
ChildTerms(autoStake) == [owner |-> Primary, delay |-> 2, since |-> 7, auto |-> autoStake,
               fees |-> 0, earned |-> 0, staked |-> 0, inbound |-> {}]
OldVote == [seat |-> P, amount |-> 30, follow |-> 17, vote |-> "Yes"]
SeatLimit == 10000
LinkLimit == 64
\* Six Council records above the protected exit floor. One already belongs
\* to the parent for revocation. Any other obligations are outside this slice.
Limit == 6
Bit(t) == IF t THEN 1 ELSE 0
Has(r) == r \in {1,3}
Pending == b.phase \in {"Held","Sent"}
Done == b.phase = "Active"
Held == Bit(Has(b.pr)) + Bit(Has(b.cr)) + Bit(Pending) * (IF Fault = "KeyRoom" THEN 1 ELSE 2)
Free == Limit - writes - Held

Init ==
    /\ seats \in 9998..10000 /\ links \in 62..64 /\ writes \in {0,2,3}
    /\ \E setting \in BOOLEAN :
        b = [phase |-> "Idle", parent |-> Original(setting), child |-> ChildTerms(setting),
            old |-> OldVote, parentLink |-> TRUE, full |-> FALSE, childLink |-> FALSE,
            pr |-> 1, cr |-> 0, parentAtCommit |-> 0, revokedChild |-> FALSE,
            rights |-> {}, voted |-> {}, atCapacity |-> FALSE]
    /\ event = "Init"

Refuse(e) == /\ event' = e /\ UNCHANGED <<b,seats,links,writes>>

\* The admitted operation reserves a seat, an available reverse edge, a
\* completion record and a revocation record. Neither index can overbook.
Admit ==
    /\ b.phase = "Idle"
    /\ IF seats = SeatLimit THEN Refuse("NoNeuron")
       ELSE IF Free < 3 THEN Refuse("NoHistory")
       ELSE /\ b' = [b EXCEPT !.phase = "Held", !.full = (links = LinkLimit)] /\ writes' = writes+1
            /\ event' = "Admit" /\ UNCHANGED <<seats,links>>

\* A competing claim, another follower and unrelated history writes are
\* admitted independently before the delayed receipt returns.
Compete ==
    /\ Pending
    /\ \/ /\ seats + Bit(Fault # "Seat") < SeatLimit
          /\ seats' = seats+1 /\ event' = "NewSeat"
          /\ UNCHANGED <<b,links,writes>>
       \/ /\ b.parentLink /\ links + Bit(Fault # "Link") < LinkLimit
          /\ links' = links+1 /\ event' = "NewLink"
          /\ UNCHANGED <<b,seats,writes>>
       \/ /\ Free > 0 /\ writes' = writes+1 /\ event' = "NewWrite"
          /\ UNCHANGED <<b,seats,links>>

\* An exiting followee is allowed to detach its reverse edges. The pending
\* child releases its link reservation, and cannot revive that relationship.
Detach ==
    /\ Pending /\ b.parentLink /\ links' = 0
    /\ b' = [b EXCEPT !.parentLink = FALSE] /\ event' = "Detached"
    /\ UNCHANGED <<seats,writes>>

\* A missed ledger reply retains all reservations. A later receipt can
\* arrive after a key revocation, a follower departure or both.
Debit ==
    /\ b.phase = "Held" /\ b' = [b EXCEPT !.phase = "Sent"]
    /\ event' = "Lost" /\ UNCHANGED <<seats,links,writes>>
KeepKey == CASE Fault = "Resurrect" -> TRUE
                [] Fault = "Revision" -> Has(b.pr)
                [] OTHER -> b.pr = 1
Rights == IF KeepKey THEN
             IF Fault = "Broaden" THEN WithSigner \cup {<<Key,"Split">>}
             ELSE WithSigner
          ELSE OwnerRights
Publish ==
    [b EXCEPT !.phase = "Active", !.parentAtCommit = b.pr,
       !.cr = Bit(KeepKey), !.rights = Rights,
       !.child = [b.parent EXCEPT !.fees = 0, !.earned = 0,
                                  !.staked = 0, !.inbound = {},
                                  !.auto = IF Fault = "Auto" THEN TRUE ELSE @],
       !.childLink = (b.parentLink /\ ~b.full) \/ Fault = "Reattach",
       !.old = IF Fault = "Rewrite" THEN [OldVote EXCEPT !.vote = "Unset"] ELSE @,
       !.atCapacity = (seats = SeatLimit-1 /\ links = LinkLimit-1 /\ Free = 0)]
Fits ==
    /\ seats < SeatLimit /\ (~b.parentLink \/ b.full \/ links < LinkLimit)
    /\ writes + Bit(Has(b.pr)) + 1 + Bit(KeepKey) <= Limit
Settle ==
    /\ b.phase = "Sent" /\ Fits
    /\ \E commit \in BOOLEAN :
          /\ b' = IC!Commit(b,Publish,TRUE,commit)
          /\ writes' = IC!Commit(writes,writes+1,TRUE,commit)
          /\ seats' = IC!Commit(seats,seats+1,TRUE,commit)
          /\ links' = IC!Commit(links,links+Bit(b.parentLink /\ ~b.full),TRUE,commit)
          /\ event' = IF commit THEN "Receipt" ELSE "Trap"

RevokeParent ==
    /\ (Pending \/ Done) /\ b.pr = 1
    /\ b' = [b EXCEPT !.pr = 2,
                   !.cr = IF Fault = "Cascade" /\ Has(b.cr) THEN 2 ELSE @,
                   !.rights = IF Fault = "Cascade" /\ Has(b.cr) THEN OwnerRights ELSE @]
    /\ writes' = writes+1 /\ event' = "RevokeParent"
    /\ UNCHANGED <<seats,links>>
Regrant ==
    /\ Pending /\ b.pr = 2 /\ Free >= 2
    /\ b' = [b EXCEPT !.pr = 3] /\ writes' = writes+1
    /\ event' = "Regrant" /\ UNCHANGED <<seats,links>>
RevokeChild ==
    /\ Done /\ b.cr = 1
    /\ b' = [b EXCEPT !.cr = 2, !.rights = OwnerRights, !.revokedChild = TRUE]
    /\ writes' = writes+1 /\ event' = "RevokeChild"
    /\ UNCHANGED <<seats,links>>

\* The same signed revision-1 request is attempted on each distinct seat
\* after activation. Withdrawal, splitting and critical votes stay owner-only.
Vote(i) ==
    /\ Done /\ i \notin b.voted
    /\ IF (IF i = P THEN b.pr ELSE b.cr) # 1 THEN Refuse(IF i=P THEN "DenyP" ELSE "DenyC")
       ELSE /\ b' = [b EXCEPT !.voted = @ \cup {i}]
            /\ event' = IF i=P THEN "VoteP" ELSE "VoteC"
            /\ UNCHANGED <<seats,links,writes>>

Next == Admit \/ Compete \/ Detach \/ Debit \/ Settle \/ RevokeParent \/ Regrant
        \/ RevokeChild \/ Vote(P) \/ Vote(C) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

SplitInheritanceSafe ==
    /\ b.old = OldVote /\ b.parent = Original(b.parent.auto)
    /\ seats <= SeatLimit /\ links <= LinkLimit /\ Free >= 0
    /\ (b.phase = "Sent" => Fits)
    /\ IF Done
       THEN /\ b.child = ChildTerms(b.parent.auto) /\ b.childLink = (b.parentLink /\ ~b.full)
            /\ b.cr = IF b.revokedChild THEN 2 ELSE Bit(b.parentAtCommit = 1)
            /\ b.rights = IF Has(b.cr) THEN WithSigner ELSE OwnerRights
       ELSE /\ b.cr = 0 /\ b.rights = {} /\ b.voted = {}

NeverEnabled == ~(Done /\ b.child.auto)
NeverDisabled == ~(Done /\ ~b.child.auto)
NeverBothVote == ~(b.voted = {P,C})
NeverRevokePending == ~(event = "Receipt" /\ b.pr = 2 /\ b.cr = 0)
NeverRegrantPending == ~(event = "Receipt" /\ b.pr = 3 /\ b.cr = 0)
NeverChildRevoked == ~(event = "DenyC" /\ b.cr = 2 /\ b.pr = 1 /\ P \in b.voted)
NeverParentRevoked == ~(event = "DenyP" /\ b.pr = 2 /\ b.cr = 1 /\ C \in b.voted)
NeverFullReceipt == ~(event = "Receipt" /\ b.atCapacity)
NeverLastRevocation == ~(event = "RevokeChild" /\ b.pr = 2 /\ b.atCapacity /\ writes = Limit)
NeverNoNeuron == event # "NoNeuron"
NeverFullDirect == ~(Done /\ b.parentLink /\ ~b.childLink /\ links = LinkLimit /\ C \in b.voted)
NeverNoHistory == event # "NoHistory"
NeverDetached == ~(event = "Receipt" /\ ~b.parentLink /\ ~b.childLink)
NeverTrapped == ~(event = "Trap" /\ b.phase = "Sent" /\ b.pr = 2)
=============================================================================
