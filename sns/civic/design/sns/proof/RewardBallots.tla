---------------------------- MODULE RewardBallots ----------------------------
EXTENDS Integers
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES profile, kind, choice, day, book, answer
vars == <<profile,kind,choice,day,book,answer>>

\* Start immediately after a second voter makes a motion irreversible.
\* Frozen powers are 2,6,2. The proposer voted Yes. A second Yes yields
\* adoption, a second No yields rejection. Critical proposals stay open.
\* "Old" represents an ineligible proposal carried into an active epoch.
\* "Cancelled" represents a roll which never opened.
Enabled == profile # "Disabled"
Eligible == profile="New"
Motion == kind # "Critical"
Deadline == CASE kind="Extended" -> 6 [] Motion -> 4 [] OTHER -> 5
Final == IF choice="Yes" THEN "Adopted" ELSE "Rejected"
Cancelled == profile="Cancelled"
BallotWindow == ~Cancelled /\ (~Motion \/ Eligible)
Empty == <<0,0,0>>
Daily == IF Enabled THEN 10 ELSE 0

Init ==
    /\ profile \in {"New","Disabled","Old","Cancelled"}
    /\ kind \in {"Motion","Extended","Critical"}
    /\ choice \in {"Yes","No"}
    /\ day=0 /\ answer="None"
    /\ book=[result |-> IF Cancelled THEN "Cancelled" ELSE IF Motion THEN Final ELSE "Open",
             decisions |-> IF Cancelled \/ Motion THEN 1 ELSE 0,
             vote |-> "None", castAt |-> -1, sealed |-> ~BallotWindow,
             reserved |-> IF BallotWindow THEN 2 ELSE 0,
             paid |-> FALSE, last |-> 0, carry |-> 0, maturity |-> Empty]

\* The final voter uses one reserved record. A duplicate request must
\* fail even if it reverses the choice. No fee or decision is run again.
TryVote(v) ==
    LET ready == /\ ~book.sealed /\ (day<Deadline \/ (Fault="AtCutoff" /\ day=Deadline))
                 /\ (book.vote="None" \/ Fault="RepeatVote")
                 /\ (~Motion \/ Fault # "BlockMotion")
        allowed == BallotWindow /\ book.vote="None" /\ day<Deadline
        next == [book EXCEPT !.vote=v, !.castAt=day, !.reserved=@-1,
                        !.decisions=IF Motion /\ Fault="Redecide" THEN @+1 ELSE @]
    IN /\ \E ok \in BOOLEAN :
           /\ book'=IC!Commit(book,next,ok,ready)
           /\ answer'=IF ~ok THEN answer ELSE IF allowed # ready THEN "Error"
                      ELSE IF ready THEN "Accepted"
                      ELSE IF day=Deadline THEN "Deadline"
                      ELSE IF book.vote#"None" THEN "Duplicate" ELSE "Refused"
       /\ UNCHANGED <<profile,kind,choice,day>>

\* Advance one day at a time, keeping a window to race the timer with
\* the deadline vote. Seal spends the last reserved record, releasing any
\* unused voting capacity. A critical policy decision occurs here only.
Tick ==
    /\ day=book.last /\ day<=Deadline /\ day'=day+1
    /\ book'=IF Fault="DropSlots" /\ Motion /\ ~book.sealed
              THEN [book EXCEPT !.reserved=0] ELSE book
    /\ UNCHANGED <<profile,kind,choice,answer>>
Seal ==
    /\ day>=Deadline /\ ~book.sealed /\ book.reserved>0
    /\ LET next == [book EXCEPT !.sealed=TRUE, !.reserved=0, !.result=Final,
                                !.decisions=IF Motion THEN @ ELSE @+1]
       IN \E ok \in BOOLEAN : book'=IC!Commit(book,next,ok,TRUE)
    /\ UNCHANGED <<profile,kind,choice,day,answer>>

\* Ten daily units is an example of a 5% rate on 73,050 atomic units.
\* Empty rounds roll over intact. For a nonempty event, floor individual
\* shares and leave rounding dust unissued. Never reward the vote twice.
Settle ==
    /\ day>book.last /\ (day<Deadline \/ book.sealed)
    /\ LET entitled == Eligible \/ (profile="Old" /\ Fault="Backfill")
           matured == day>=Deadline \/ (Motion /\ Fault="AtDecision")
           paying == entitled /\ matured /\ (~book.paid \/ Fault="Repay")
           purse == book.carry + Daily
           power == IF book.vote="None" THEN <<2,6,0>> ELSE <<2,6,2>>
           total == power[1]+power[2]+power[3]
           next == [book EXCEPT !.last=day, !.paid=@ \/ paying,
                          !.carry=IF paying \/ Fault="LoseCarry" THEN 0 ELSE purse,
                          !.maturity=IF ~paying THEN @ ELSE
                              [i \in 1..3 |-> book.maturity[i]+(power[i]*purse) \div total]]
       IN \E ok \in BOOLEAN : book'=IC!Commit(book,next,ok,TRUE)
    /\ UNCHANGED <<profile,kind,choice,day,answer>>
Next == Tick \/ Seal \/ Settle \/ (\E v \in {"Yes","No"} : TryVote(v)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

Due == Eligible /\ book.last>=Deadline
Expected ==
    CASE ~Due -> Empty
      [] Deadline=4 -> IF book.vote="None" THEN <<10,30,0>> ELSE <<8,24,8>>
      [] Deadline=5 -> IF book.vote="None" THEN <<12,37,0>> ELSE <<10,30,10>>
      [] OTHER -> IF book.vote="None" THEN <<15,45,0>> ELSE <<12,36,12>>
BallotsSafe ==
    /\ answer # "Error"
    /\ book.result=(IF Cancelled THEN "Cancelled" ELSE IF Motion \/ book.sealed THEN Final ELSE "Open")
    /\ book.decisions=(IF Motion \/ book.sealed THEN 1 ELSE 0)
    /\ book.reserved=(IF book.sealed THEN 0 ELSE IF book.vote="None" THEN 2 ELSE 1)
    /\ (book.vote#"None" => BallotWindow /\ book.castAt \in 0..(Deadline-1))
    /\ (book.last>=Deadline => book.sealed)
    /\ book.paid=Due /\ book.maturity=Expected
    /\ book.carry=Daily*(IF Due THEN book.last-Deadline ELSE book.last)

NeverAdopted == ~(kind="Motion" /\ Final="Adopted" /\ Due /\ book.castAt=3 /\ book.vote="No")
NeverRejected == ~(kind="Motion" /\ Final="Rejected" /\ Due /\ book.castAt=3 /\ book.vote="Yes")
NeverExtended == ~(kind="Extended" /\ book.castAt=5 /\ Due)
NeverDuplicate == ~(Motion /\ book.vote#"None" /\ answer="Duplicate" /\ Due)
NeverCutoff == ~(Eligible /\ Motion /\ book.vote="None" /\ answer="Deadline" /\ Due)
NeverCritical == ~(~Motion /\ Due /\ book.maturity= <<12,37,0>> /\ book.last=6)
NeverDisabled == ~(profile="Disabled" /\ Motion /\ book.last=5 /\ answer="Refused")
NeverOld == ~(profile="Old" /\ Motion /\ book.last=5 /\ book.carry=50)
NeverCancelled == ~(Cancelled /\ book.last=5 /\ book.carry=50)
==============================================================================
