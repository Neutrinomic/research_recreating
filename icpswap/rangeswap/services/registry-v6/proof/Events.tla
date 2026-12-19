----------------------------- MODULE Events -----------------------------
EXTENDS Integers, Sequences
CONSTANT Bug
VARIABLES i, state, effect, reply, shown
vars == <<i,state,effect,reply,shown>>

\* Each run observes one retained operation at one chosen revision.
\* The table is a key space of examples, not a simultaneous balance trace.
\* "key" is the wallet ticket, supplemental exit ordinal or treasury ID.
R(lane,owner,id,key,kind,amount,link) ==
    [lane |-> lane, owner |-> owner, id |-> id, key |-> key,
     kind |-> kind, amount |-> amount, link |-> link]
Rows == << R("Submit",   "A",1,1,"Stage",   29,0),
           R("Expanded", "B",1,2,"Pull",    30,0),
           R("Expanded", "A",2,3,"Withdraw",17,0),
           R("Expanded", "A",3,4,"Issue",    3,0),
           R("Expanded", "B",2,5,"Issue",    5,0),
           R("Expanded", "A",4,6,"Return",   0,4),
           R("Expanded", "B",3,7,"Create",   0,5),
           R("Exit",     "A",1,2,"Exit",    12,0),
           R("Exit",     "B",1,1,"Exit",    18,0),
           R("Treasury", "G",1,1,"Treasury",60,0) >>
Indices == DOMAIN Rows
Ordinary(r) == r.lane \in {"Submit","Expanded"}
Original == Rows[i]
NoBlock == -1
\* The first monetary success is at ledger index zero. A CREATE Finish
\* carries zero in the same integer field but never implies a payment.
Index(r) == IF r.kind \in {"Stage","Create"} THEN 0 ELSE r.key+8
Money(r) == r.kind \in {"Stage","Pull","Withdraw","Exit","Treasury"}
Init ==
    /\ i \in Indices
    /\ state \in CASE Original.kind="Issue"  -> {"Ready","Held","Returned","Spent"}
                  [] Original.kind="Return" -> {"Done"}
                  [] Original.kind="Create" -> {"Pending","Exists"}
                  [] OTHER -> {"Pending"}
    /\ effect=FALSE /\ reply=FALSE /\ shown=[row |-> Original, amount |-> 0, event |-> "Unread", block |-> NoBlock, current |-> state]

\* A ledger may already have executed even if the registry has no reply.
Peer ==
    /\ shown.event="Unread" /\ Money(Original) /\ state="Pending" /\ ~effect
    /\ effect'=TRUE /\ UNCHANGED <<i,state,reply,shown>>
Settle ==
    /\ shown.event="Unread" /\ state="Pending"
    /\ state' \in (IF Money(Original) THEN {IF effect THEN "Done" ELSE "Refused"}
                                      ELSE {"Done","Refused"})
    /\ UNCHANGED <<i,effect,reply,shown>>

\* An admission identifies an ordinary request by owner and id. Finish
\* uses a global ticket. ExitReply uses owner and sequence. A treasury
\* reply has no caller or beneficiary in its payload, just the spend ID.
Lookup(r,isReply) ==
    CASE Ordinary(r) /\ isReply ->
           IF Bug="Ticket" THEN r.id
           ELSE CHOOSE j \in Indices : Ordinary(Rows[j]) /\ Rows[j].key=r.key
      [] Ordinary(r) ->
           IF Bug="Owner" /\ r.id=1 THEN 1
           ELSE CHOOSE j \in Indices : Ordinary(Rows[j]) /\ Rows[j].owner=r.owner /\ Rows[j].id=r.id
      [] r.lane="Exit" ->
           IF Bug="Sequence" THEN 9
           ELSE CHOOSE j \in Indices : Rows[j].lane="Exit" /\ Rows[j].owner=r.owner /\ Rows[j].id=r.id
      [] OTHER ->
           IF Bug="Lane" THEN r.id
           ELSE CHOOSE j \in Indices : Rows[j].lane="Treasury" /\ Rows[j].id=r.id

Show(isReply) ==
    LET r == Rows[Lookup(Original,isReply)]
        n == IF r.link=0 THEN r.amount ELSE IF Bug="Price" THEN 9 ELSE Rows[r.link].amount
        accepted == state="Done"
        verdict == IF isReply THEN (IF accepted THEN "Accepted" ELSE "Refused")
                   ELSE IF Bug="Premature" /\ accepted THEN "Accepted"
                   ELSE IF Bug="Missing" /\ state="Pending" THEN "Refused"
                   ELSE "Submitted"
        block == IF isReply /\ accepted /\ (Money(r) \/ Bug="Activation")
                    /\ (Index(r)#0 \/ Bug#"Zero") THEN Index(r) ELSE NoBlock
    IN [row |-> r, amount |-> n, event |-> verdict, block |-> block,
        current |-> IF Bug="State" /\ ~isReply THEN "Pending" ELSE state]

Read ==
    /\ shown.event="Unread"
    /\ reply' \in (IF state \in {"Done","Refused"} /\ Original.kind#"Return"
                    THEN BOOLEAN ELSE {FALSE})
    /\ shown'=Show(reply')
    /\ UNCHANGED <<i,state,effect>>
Next == Peer \/ Settle \/ Read \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

EventProjection ==
    shown.event#"Unread" =>
      /\ shown.row=Original /\ shown.current=state
      /\ shown.amount=CASE i=6 -> 3 [] i=7 -> 5 [] OTHER -> Original.amount
      /\ shown.event=IF ~reply THEN "Submitted" ELSE IF state="Done" THEN "Accepted" ELSE "Refused"
      /\ shown.block=IF reply /\ effect THEN Index(Original) ELSE NoBlock

NeverLost == ~(shown.event#"Unread" /\ effect /\ state="Pending")
NeverLate == ~(shown.event#"Unread" /\ ~reply /\ effect /\ state="Done")
NeverZero == ~(shown.event#"Unread" /\ i=1 /\ reply /\ effect)
NeverRefused == ~(shown.event#"Unread" /\ i=3 /\ reply /\ state="Refused")
NeverReturn == ~(shown.event#"Unread" /\ i=6)
NeverActive == ~(shown.event#"Unread" /\ i=7 /\ reply /\ state="Done")
NeverExisting == ~(shown.event#"Unread" /\ i=7 /\ state="Exists")
NeverExit == ~(shown.event#"Unread" /\ i=8 /\ reply /\ effect)
NeverTreasury == ~(shown.event#"Unread" /\ i=10 /\ reply /\ effect)
=======================================================================
