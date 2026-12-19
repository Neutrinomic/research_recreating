-------------------------- MODULE VotingRewards --------------------------
EXTENDS Integers
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES ready, changed, book, stale
vars == <<ready, changed, book, stale>>

\* Three permanent neuron IDs. Their final, frozen ballots are:
\* 1 = Yes 3, No 2, abstain 7. 2 = No 1, Yes 4, copied Yes 2.
\* A third cancelled roll has no rewardable votes.
Neurons == 1..3
Weight(p,i) == IF p=1 THEN <<3,2,7>>[i] ELSE <<1,4,2>>[i]
Votes(p,i) == IF p=1 THEN <<"Yes","No","Abstain">>[i] ELSE <<"No","Yes","Yes">>[i]
Sum(f) == f[1]+f[2]+f[3]
Empty == <<0,0,0>>
\* A constant SNS rate example (5% annual, one day, 365.25-day years).
\* Small atomic units make a full day's accrual exactly 11.
Accrue(supply) == (supply*4) \div (20*1461)
Daily == Accrue(80355)
\* Rejected and adopted decisions may close at different times. Later
\* decisions belong to a future event, even during the last page.
Init ==
    /\ ready \in SUBSET {1,2}
    /\ changed = FALSE /\ stale = FALSE
    /\ book = [batch |-> ready, event |-> 1, phase |-> "Count", cursor |-> 0,
               shares |-> Empty, earned |-> Empty, budget |-> Daily,
               prior |-> {}, maturity |-> Empty]
Later ==
    /\ ready # {1,2} /\ ready' = {1,2}
    /\ UNCHANGED <<changed,book,stale>>
TopUp ==
    /\ ~changed /\ changed' = TRUE
    /\ UNCHANGED <<ready,book,stale>>
Accepted(p,i) ==
    \/ Votes(p,i) = "Yes"
    \/ (Votes(p,i) = "No" /\ Fault # "OnlyYes")
    \/ (Votes(p,i) = "Abstain" /\ Fault = "Abstain")
Share(p,i) ==
    LET selected == IF Fault = "ChangeBatch" THEN ready \ book.prior ELSE book.batch
    IN IF p \in selected /\ Accepted(p,i)
       THEN Weight(p,i) + (IF i=1 /\ changed /\ Fault = "LivePower" THEN 4 ELSE 0)
       ELSE 0
\* One bounded page per committed turn. An earlier cursor cannot add twice.
Count(i) ==
    LET next == [book EXCEPT !.shares[i] = @ + Share(1,i)+Share(2,i),
                             !.cursor = i, !.phase = IF i=3 THEN "Credit" ELSE "Count"]
    IN /\ book.phase = "Count" /\ i \in 1..(book.cursor+1)
       /\ stale' = ((i <= book.cursor) \/ stale)
       /\ \E ok \in BOOLEAN : book' = IC!Commit(book,next,ok,i>book.cursor \/ Fault="Duplicate")
       /\ UNCHANGED <<ready,changed>>
Credit(i) ==
    LET amt == IF Sum(book.shares) = 0 THEN 0
               ELSE (book.shares[i]*book.budget) \div Sum(book.shares)
        next == [book EXCEPT !.earned[i] = @+amt, !.maturity[i] = @+amt,
                             !.cursor = @+1, !.phase = IF i=3 THEN "Done" ELSE "Credit"]
    IN /\ book.phase = "Credit" /\ i = book.cursor-2
       /\ \E ok \in BOOLEAN : book' = IC!Commit(book,next,ok,TRUE)
       /\ UNCHANGED <<ready,changed,stale>>
NewRound ==
    LET carry == IF book.batch={} \/ Fault="AlwaysCarry" THEN book.budget ELSE 0
        batch == IF Fault="RewardTwice" THEN ready ELSE ready \ book.batch
        next == [book EXCEPT !.batch = batch, !.prior = book.batch,
                             !.phase = "Count", !.cursor = 0, !.event = 2,
                             !.shares = Empty, !.earned = Empty, !.budget = Daily + carry]
    IN /\ book.phase="Done" /\ book.event=1
       /\ \E ok \in BOOLEAN : book' = IC!Commit(book,next,ok,TRUE)
       /\ UNCHANGED <<ready,changed,stale>>
Next == Later \/ TopUp \/ NewRound \/ (\E i \in Neurons : Count(i) \/ Credit(i)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Independent reference amounts for each possible set of finalized polls.
Expected == CASE book.batch = {} -> Empty
              [] book.batch = {1} -> <<3,2,0>>
              [] book.batch = {2} -> <<1,4,2>>
              [] OTHER -> <<4,6,2>>
Credits(b,rolled) ==
    CASE b = {} -> Empty
      [] b = {1} -> IF rolled THEN <<13,8,0>> ELSE <<6,4,0>>
      [] b = {2} -> IF rolled THEN <<3,12,6>> ELSE <<1,6,3>>
      [] OTHER -> IF rolled THEN <<7,11,3>> ELSE <<3,5,1>>
Rolled == book.event=2 /\ book.prior={}
RewardsSafe ==
    /\ book.batch \subseteq ready
    /\ book.batch \cap book.prior = {}
    /\ book.cursor \in 0..6
    /\ book.budget = (IF Rolled THEN 22 ELSE 11)
    /\ Sum(book.maturity) <= book.event*11
    /\ \A i \in Neurons :
           /\ book.shares[i] = IF book.cursor >= i THEN Expected[i] ELSE 0
           /\ book.earned[i] = IF book.cursor >= i+3 THEN Credits(book.batch,Rolled)[i] ELSE 0
           /\ book.maturity[i] = Credits(book.prior,FALSE)[i] + book.earned[i]

NeverAll == ~(book.phase="Done" /\ book.batch={1,2} /\ book.maturity= <<3,5,1>>)
NeverMixed == ~(book.phase="Done" /\ book.batch={1} /\ book.earned= <<6,4,0>>)
NeverLater == ~(book.phase="Done" /\ book.prior={2} /\ book.batch={1} /\ changed)
NeverStale == ~(book.phase="Done" /\ stale /\ book.batch={1,2})
NeverCarry == ~(book.phase="Done" /\ Rolled /\ book.maturity= <<7,11,3>>)
=============================================================================
