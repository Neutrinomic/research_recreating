------------------------------ MODULE Ballot ------------------------------
EXTENDS ICRules, ICClock, FiniteSets

\* One successful submission at time 0. Unit of time is half a day.
\* Members 1..3 qualify, 4 joins after submission, 0 is anonymous.
\* Profile sums are 100, chosen to expose strict and inclusive boundaries.
CONSTANT Fault
Profiles == {<<2,48,50>>, <<3,30,67>>, <<20,47,33>>, <<20,48,32>>,
             <<10,10,80>>, <<70,10,20>>, <<9,10,81>>, <<2,1,97>>}
VARIABLES critical, roll, follow, clocks, changed, p, refusal
vars == <<critical, roll, follow, clocks, changed, p, refusal>>
t == Now(clocks, "dao")
period == IF critical THEN 10 ELSE 8
quiet == IF critical THEN 5 ELSE 2
threshold == IF critical THEN 67 ELSE 50
floorYes == IF critical THEN 20 ELSE 3
Members == 1..3
\* If enabled, member 3 copies member 2's direct vote on motions only.
\* Positive/negative votes are represented by "Y" and "N".
Weight(v, side, i) == IF v[i] = side THEN roll[i] ELSE 0
Total(v, side) == Weight(v,side,1) + Weight(v,side,2) + Weight(v,side,3)
DirectEnough(v) == ~critical \/ Cardinality({i \in Members : v[i] = "Y"}) >= 2
Leads(y,n) == 100*y > threshold*(y+n)
Passes(y,n,v) == Leads(y,n) /\ y >= floorYes /\ DirectEnough(v)
Early(y,n) == IF critical THEN "Open"
              ELSE IF y > 50 THEN "Adopted"
              ELSE IF n >= 50 THEN "Rejected" ELSE "Open"
Max(a,b) == IF a > b THEN a ELSE b
Min(a,b) == IF a < b THEN a ELSE b

Init ==
    /\ critical \in BOOLEAN /\ roll \in Profiles /\ follow \in BOOLEAN
    /\ clocks = Start({"dao"},0) /\ changed = FALSE /\ refusal = "None"
    /\ p = [v |-> <<"Y","-","-">>, y |-> roll[1], n |-> 0,
            copied |-> FALSE, deadline |-> period, status |-> Early(roll[1],0),
            timely |-> TRUE, afterChange |-> FALSE]

Tick ==
    /\ t < period + 2*quiet
    /\ clocks' = Advance(clocks,"dao",t+1)
    /\ UNCHANGED <<critical, roll, follow, changed, p, refusal>>

\* Member 2's current voting power falls to zero and 4 becomes eligible
\* for future proposals. Neither change may rewrite this proposal's roll.
ChangeStake ==
    /\ ~changed /\ changed' = TRUE
    /\ UNCHANGED <<critical, roll, follow, clocks, p, refusal>>

BallotWeight(i) == IF Fault = "CurrentStake" /\ changed /\ i = 2
                   THEN 0 ELSE roll[i]
Cast(i,side) ==
    LET copy == ~critical /\ follow /\ i = 2 /\ p.v[3] = "-"
        direct == [p.v EXCEPT ![i] = side]
        votes == IF copy THEN [direct EXCEPT ![3] = side] ELSE direct
        add == BallotWeight(i) + (IF copy THEN roll[3] ELSE 0)
        yes == p.y + (IF side = "Y" THEN add ELSE 0)
        no == p.n + (IF side = "N" THEN add ELSE 0)
        result == Early(yes,no)
        turn == \/ Leads(p.y,p.n) # Leads(yes,no)
                \/ /\ Fault # "Rush" /\ (critical \/ Fault # "Floor")
                   /\ Passes(p.y,p.n,p.v) # Passes(yes,no,votes)
        margin == (quiet + (period \div 2)) - (t \div 2)
        limit == IF turn /\ result = "Open"
                 THEN Min(period+2*quiet,Max(p.deadline,t+margin))
                 ELSE p.deadline
    IN [v |-> votes, y |-> yes, n |-> no, copied |-> (p.copied \/ copy),
        status |-> result, deadline |-> limit, timely |-> (p.timely /\ t < p.deadline /\ p.deadline <= limit
                  /\ (critical /\ t = period-1 /\ ~DirectEnough(p.v) /\ DirectEnough(votes)
                      /\ yes >= 20 /\ no = 0 => limit >= period+quiet)
                  /\ (~critical /\ t = period-1 /\ p.y = 2 /\ yes = 3
                      /\ no = 0 => limit > period)),
        afterChange |-> (p.afterChange \/ (changed /\ i = 2))]

\* Caller is the ballot key. No input can name a different voter's slot.
Reason(i) ==
    IF i \notin Members THEN "Ineligible"
    ELSE IF p.status # "Open" THEN "Closed"
    ELSE IF ~Live(clocks,"dao",p.deadline) THEN "Late"
    ELSE IF p.v[i] # "-" THEN "Duplicate" ELSE "OK"

SubmitVote(i,side) ==
    /\ IF Reason(i) = "OK"
       THEN /\ p' = Commit(p,Cast(i,side),TRUE,TRUE)
            /\ refusal' = refusal
       ELSE /\ refusal = "None"
            /\ refusal' = Reason(i) /\ p' = p
    /\ UNCHANGED <<critical, roll, follow, clocks, changed>>

Finalize ==
    /\ p.status = "Open" /\ t >= p.deadline
    /\ LET passes == IF Fault = "RoundDown" /\ critical
                     THEN 100*p.y >= threshold*(p.y+p.n)
                     ELSE Leads(p.y,p.n)
           ok == passes /\ p.y >= floorYes /\ DirectEnough(p.v)
       IN p' = [p EXCEPT !.status = IF ok THEN "Adopted" ELSE "Rejected"]
    /\ UNCHANGED <<critical, roll, follow, clocks, changed, refusal>>

\* A refusal is observational only. Continue its unchanged business state
\* on the sibling path without the refusal to avoid redundant histories.
Next == \/ /\ refusal = "None"
           /\ \/ Tick \/ ChangeStake \/ Finalize
              \/ (\E i \in 0..4, s \in {"Y","N"} : SubmitVote(i,s))
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Independent recount from the roll. Cross multiplication avoids rounding.
Consent ==
    /\ p.y >= floorYes
    /\ IF critical THEN p.y * 33 > p.n * 67 /\ (p.v[2] = "Y" \/ p.v[3] = "Y")
                   ELSE p.y > p.n
BallotSafe ==
    /\ p.v[1] = "Y" /\ DOMAIN p.v = Members
    /\ p.y = Total(p.v,"Y") /\ p.n = Total(p.v,"N") /\ p.y+p.n <= 100
    /\ (p.copied => ~critical /\ follow /\ p.v[2] = p.v[3] /\ p.v[3] # "-")
    /\ p.timely
    /\ p.deadline \in period..(period+2*quiet)
    /\ (p.status = "Adopted" => Consent)
    /\ (p.status = "Rejected" => ~Consent)
    /\ (p.status # "Open" /\ t < p.deadline =>
          ~critical /\ (p.y > 50 \/ p.n >= 50))

NeverExtended == p.deadline = period
NeverCopied == ~p.copied
NeverFrozen == ~(p.afterChange /\ p.y+p.n >= roll[1]+roll[2])
NeverLate == refusal # "Late"
NeverDuplicate == refusal # "Duplicate"
NeverOutside == refusal # "Ineligible"
NeverQuorum == ~(~critical /\ p.status = "Adopted" /\ p.y = 3)
NeverCritical == ~(critical /\ p.status = "Adopted" /\ p.y = 68 /\ p.n = 32)
NeverBoundary == ~(critical /\ p.status = "Rejected" /\ p.y = 67 /\ p.n = 33)
NeverBelow == ~(~critical /\ p.status = "Rejected" /\ p.y = 2 /\ p.n = 0)
NeverLateSupport == ~(critical /\ p.y = 80 /\ p.n = 0 /\ roll[1] = 70 /\ p.deadline = 15)
NeverMotionFloor == ~(~critical /\ roll[1] = 2 /\ p.y = 3 /\ p.n = 0 /\ p.deadline = 10)
NeverSingle == ~(critical /\ p.status = "Rejected" /\ p.y = 70 /\ p.n = 0)
=============================================================================
