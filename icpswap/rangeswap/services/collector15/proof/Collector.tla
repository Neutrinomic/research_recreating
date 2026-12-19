--------------------------- MODULE Collector ---------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Bug
VARIABLES history, outcome, s
vars == <<history, outcome, s>>

\* C14 has a row for each of two active users. Binding an independent V5
\* receiver or transferring a position can allocate an account WITHOUT
\* admitting a request. Merely reading an owner's balance cannot do this.
R == "receiver"
P == "recipient"
X == "observer"
Fee == 2
Zero == <<0,0>>
Bound == history # "Unbound"
Prior == history = "Existing"
FreshLP == history = "Transfer"
Same == history = "Same"
Before == {"maker","trader"} \cup (IF Prior THEN {R} ELSE {})
Receiver == IF Bound THEN {R} ELSE {}
Recipients == IF FreshLP THEN {P} ELSE IF Same THEN {R} ELSE {}
Allocated == Before \cup Receiver \cup Recipients
Gross == CASE history \in {"Unbound","Empty"} -> Zero
           [] history = "OnlyDust" -> <<0,2>>
           [] history = "Below" -> <<11,1>>
           [] history = "Single" -> <<11,0>>
           [] OTHER -> <<11,2>>
Late == history = "Late"
Eligible == Gross[1] > Fee
Paid == Gross[1]-Fee
ActualRows == Before \cup (IF s.requests=1 THEN {R} ELSE {})

Init ==
    /\ history \in {"Unbound","Empty","Existing","Transfer","Same","Credit",
                    "Below","OnlyDust","Single","Late"}
    /\ outcome \in IF Eligible THEN {"Reply","Proved","Unknown","NoEffect"} ELSE {"Skip"}
    /\ s = [pc |-> "Open", image |-> 14, pin |-> 14, users |-> Before,
            approved |-> FALSE, refused |-> FALSE, due |-> Gross, credits |-> 0,
            visible |-> <<>>, available |-> Zero, reserve |-> 0,
            requests |-> 0, debits |-> 0, ledger |-> 0, receipt |-> FALSE,
            net |-> 0, tries |-> 0, dust |-> FALSE]
Set(x) == s'=x /\ UNCHANGED <<history,outcome>>

Bind ==
    /\ s.pc="Open"
    /\ Set([s EXCEPT !.pc="Early", !.users=@ \cup Receiver \cup Recipients])

\* One eligible realization. No more trading, so repeated triggers must
\* leave both the old owner's spendable balance and the public log intact.
Discharge(pc) ==
    LET give == Bound /\ s.due # Zero
        append == give /\ s.image=15
    IN Set([s EXCEPT !.pc=pc, !.credits=IF give THEN @+1 ELSE @,
            !.visible=IF append THEN <<s.due>> ELSE @,
            !.available=IF give THEN s.due ELSE @,
            !.due=IF give THEN Zero ELSE @])
Early ==
    /\ s.pc="Early"
    /\ IF Late THEN Set([s EXCEPT !.pc="Probe"]) ELSE Discharge("Probe")

\* The audited roster contains extra known observers. Include a principal
\* only if proven by an operation, the immutable receiver or a recipient
\* of an accepted position transfer. The approved spender X never transacts.
\* The expected participant set comes from allocation events, not counts.
Seen == CASE Bug="Rows" -> ActualRows
          [] Bug="Guess" -> ActualRows \cup Recipients \cup {R}
          [] Bug="Bystander" -> ActualRows \cup Recipients \cup Receiver \cup {X}
          [] Bug="NoLP" -> ActualRows \cup Receiver
          [] OTHER -> ActualRows \cup Recipients \cup Receiver
Count == IF Bug="Twice" THEN Cardinality(ActualRows \cup Recipients) + Cardinality(Receiver)
                      ELSE Cardinality(Seen)
\* The roster's maker, receiver or transferee is replaced by X. An
\* equal count cannot substitute for corroboration of the exact principal.
Substitute == IF FreshLP THEN P ELSE IF Bound THEN R ELSE "maker"
ChangedRoster == (Allocated \ {Substitute}) \cup {X}
Probe ==
    /\ s.pc="Probe"
    /\ LET actual == IF Bug="Swap" THEN Cardinality(ChangedRoster)=Cardinality(s.users)
                                  ELSE ChangedRoster=s.users
       IN Set([s EXCEPT !.pc="Review", !.refused=~actual])
Review ==
    /\ s.pc="Review"
    /\ Set([s EXCEPT !.pc="Checked",
            !.approved=(Count=Cardinality(s.users) /\ Seen=s.users)])
Keep ==
    /\ s.pc="Checked" /\ s.approved
    /\ Set([s EXCEPT !.pc="Kept", !.image=15,
            !.users=IF Bug="Drop" THEN ActualRows ELSE @,
            !.visible=IF s.credits=1 /\ Bug#"Omit" THEN <<Gross>> ELSE <<>>,
            !.available=IF Bug="Restore" THEN Zero ELSE @,
            !.credits=IF Bug="Replay" THEN @+@ ELSE @])
\* The pool remains fenced until V7 has observed and recorded C15.
Confirm ==
    /\ s.pc="Kept"
    /\ Set([s EXCEPT !.pc="Ready", !.pin=IF Bug="Stale" THEN 14 ELSE 15])
Wake ==
    /\ s.pc="Ready"
    /\ Discharge("Read")
\* One fee-paying withdrawal. The second side is zero or at/below fee.
\* A second timer tick or a manual trigger may arrive during the request.
Read ==
    /\ s.pc="Read"
    /\ Set([s EXCEPT !.pc=IF s.available[1]>Fee THEN "Send" ELSE "Finish",
            !.requests=IF s.available[1]>Fee THEN 1 ELSE 0,
            !.reserve=IF s.available[1]>Fee THEN s.available[1] ELSE 0,
            !.available[1]=IF Bug="Spend" THEN @ ELSE 0])
Send ==
    /\ s.pc="Send"
    /\ LET done == outcome#"NoEffect"
       IN Set([s EXCEPT !.pc=IF outcome="Reply" THEN "Evidence" ELSE "Wait",
               !.debits=IF done THEN 1 ELSE 0, !.ledger=IF done THEN Paid ELSE 0])
Wait ==
    /\ s.pc="Wait"
    /\ Set([s EXCEPT !.pc=IF outcome="Proved" THEN "Evidence" ELSE "Finish",
            !.reserve=IF Bug="Timeout" THEN 0 ELSE @,
            !.debits=IF Bug="Resend" THEN @+1 ELSE @])
Evidence ==
    /\ s.pc="Evidence"
    /\ Set([s EXCEPT !.pc="Status", !.reserve=0, !.receipt=TRUE,
            !.visible=IF Bug="NetLog" THEN <<<<Paid,Gross[2]>>>> ELSE @])
Status ==
    /\ s.pc="Status"
    /\ Set([s EXCEPT !.pc="Finish", !.net=IF Bug="Gross" THEN Gross[1] ELSE Paid])
Finish ==
    /\ s.pc="Finish" /\ s.tries=1
    /\ Set([s EXCEPT !.pc="Done", !.dust=(s.available[2]>0),
            !.available[2]=IF Bug="Dust" /\ @=Fee THEN 0 ELSE @,
            !.net=IF Bug="Trust" /\ s.credits=1 THEN Gross[1] ELSE @])
Retry ==
    /\ s.pc \in {"Read","Send","Wait","Evidence","Status","Finish"}
    /\ s.tries=0
    /\ Set([s EXCEPT !.tries=1,
            !.credits=IF Bug="Again" /\ s.credits=1 THEN @+1 ELSE @,
            !.requests=IF Bug="Repeat" /\ s.requests=1 THEN @+1 ELSE @])
Next == Bind \/ Early \/ Probe \/ Review \/ Keep \/ Confirm \/ Wake \/ Read \/ Send
     \/ Wait \/ Evidence \/ Status \/ Finish \/ Retry
     \/ (s.pc="Done" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

Registered == s.pc \notin {"Open","Early","Probe","Review","Checked","Kept"}
Checked == s.pc \notin {"Open","Early","Probe","Review"}
Credited == s.pc \notin {"Open","Early"} /\ Gross#Zero /\ (~Late \/ (Registered /\ s.pc#"Ready"))
Took == s.pc \in {"Send","Wait","Evidence","Status","Finish","Done"} /\ Eligible
Proven == s.pc \in {"Status","Finish","Done"} /\ outcome \in {"Reply","Proved"}
Sent == Took /\ s.pc#"Send" /\ outcome#"NoEffect"
ReceiverKeep ==
    /\ s.users = (IF s.pc="Open" THEN Before ELSE Allocated)
    /\ s.refused = (Checked \/ s.pc="Review")
    /\ Checked => (s.approved /\ Seen=Allocated /\ Count=Cardinality(Allocated))
    /\ s.pin = (IF Registered THEN 15 ELSE 14)
    /\ s.image = (IF Registered \/ s.pc="Kept" THEN 15 ELSE 14)
    /\ s.credits = (IF Credited THEN 1 ELSE 0)
    /\ s.due = (IF Credited THEN Zero ELSE Gross)
    /\ s.visible = (IF Credited /\ s.image=15 THEN <<Gross>> ELSE <<>>)
    /\ s.requests = (IF Took THEN 1 ELSE 0)
    /\ s.available[2] = (IF Credited THEN Gross[2] ELSE 0)
    /\ s.available[1] = (IF Credited /\ ~Took THEN Gross[1] ELSE 0)
    /\ s.reserve = (IF Took /\ ~Proven THEN Gross[1] ELSE 0)
    /\ s.receipt = Proven
    /\ s.debits = (IF Sent THEN 1 ELSE 0)
    /\ s.ledger = (IF Sent THEN Paid ELSE 0)
    /\ s.net = (IF Proven /\ s.pc#"Status" THEN Paid ELSE 0)
    /\ s.net <= s.ledger
    /\ s.due[1]+s.available[1]+s.reserve+(IF s.receipt THEN s.ledger+Fee ELSE 0)=Gross[1]
    /\ s.due[2]+s.available[2]=Gross[2]

NeverCorrection == ~(history="Transfer" /\ s.pc="Checked" /\ s.refused /\ s.approved)
NeverBound == ~(history="Empty" /\ s.pc="Checked" /\ R \in s.users /\ R \notin ActualRows)
NeverUnbound == ~(history="Unbound" /\ s.pc="Kept" /\ R \notin s.users)
NeverOverlap == ~(history="Existing" /\ s.pc="Checked" /\ Cardinality(s.users)=3)
NeverTransfer == ~(history="Transfer" /\ s.pc="Kept" /\ Cardinality(s.users)=4)
NeverSame == ~(history="Same" /\ s.pc="Checked" /\ Cardinality(s.users)=3)
NeverRecovered == ~(history="Credit" /\ s.pc="Kept" /\ s.available= <<11,2>> /\ s.requests=0)
NeverFresh == ~(history="Late" /\ s.pc="Read" /\ s.visible= <<Gross>> /\ s.reserve=0)
NeverPaid == ~(history="Credit" /\ s.pc="Done" /\ s.net=9 /\ s.tries=1 /\ s.dust)
NeverBelow == ~(history="Below" /\ s.pc="Done" /\ s.available[2]=1 /\ s.dust)
NeverDust == ~(history="OnlyDust" /\ s.pc="Done" /\ s.requests=0 /\ s.dust)
NeverLost == ~(s.pc="Done" /\ s.reserve=11 /\ s.ledger=9 /\ s.net=0)
NeverMissing == ~(s.pc="Done" /\ s.reserve=11 /\ s.ledger=0 /\ s.net=0)
NeverProved == ~(s.pc="Done" /\ outcome="Proved" /\ s.net=9 /\ s.debits=1)
NeverRace == ~(s.pc="Send" /\ s.tries=1 /\ s.requests=1 /\ s.reserve=11)
\* This is conditional progress. Timeouts without evidence do not imply
\* eventual payment. Unfair excludes wake to exhibit an idle counterexample.
Fair == Spec /\ WF_vars(Next)
Unfair == Spec /\ WF_vars(Next /\ s.pc#"Ready")
Final ==
    /\ s.pc="Done" /\ s.pin=15 /\ s.image=15
    /\ s.available[2]=Gross[2]
    /\ IF outcome \in {"Reply","Proved"} THEN s.net=Paid /\ s.receipt
       ELSE IF Eligible THEN s.reserve=Gross[1] /\ ~s.receipt
       ELSE s.requests=0
Completion == <>Final
=============================================================================
