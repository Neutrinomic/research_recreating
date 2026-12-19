--------------------------- MODULE JourneyPolls ---------------------------
EXTENDS ICRules, ICClock, FiniteSets
CONSTANT Fault
VARIABLES clock, critical, p
vars == <<clock,critical,p>>

\* Six equal frozen seats. Proposer 1 already voted Yes. Seats 2..5 can
\* vote in either order and seat 6 abstains. Seat 2 loses live eligibility
\* one second after opening. There is no change to the published roll.
Day == 86400
Period == IF critical THEN 5*Day ELSE 4*Day
Quiet == IF critical THEN (5*Day) \div 2 ELSE Day
Cap == Period + 2*Quiet
t == Now(clock,"governance")
Max(a,b) == IF a > b THEN a ELSE b
Min(a,b) == IF a < b THEN a ELSE b
Yes(v) == Cardinality({i \in 1..6 : v[i] = "Y"})
No(v) == Cardinality({i \in 1..6 : v[i] = "N"})
Leads(v) == 100*Yes(v) > (IF critical THEN 67 ELSE 50)*(Yes(v)+No(v))
Early(v) == ~critical /\ (Yes(v) > 3 \/ No(v) >= 3)
Result(v) == IF Leads(v) /\ (~critical \/ Yes(v) >= 2)
             THEN "Adopted" ELSE "Rejected"

Init ==
    /\ critical \in BOOLEAN /\ clock = Start({"governance"},0)
    /\ p = [status |-> "Open", votes |-> <<"Y","-","-","-","-","-">>,
            deadline |-> Period, previous |-> 0, lastTurn |-> 0,
            votedAfterLoss |-> FALSE, votedAtOldEnd |-> FALSE]

\* Jump to the live-eligibility change, the last second, the deadline,
\* or a superseded deadline. The clock cannot be moved backwards.
Tick ==
    /\ p.status = "Open"
    /\ \E next \in {1,p.deadline-1,p.deadline,p.previous} :
        /\ t < next /\ clock' = Advance(clock,"governance",next)
    /\ UNCHANGED <<critical,p>>

Vote(i,side) ==
    /\ p.status = "Open" /\ p.votes[i] = "-"
    /\ Live(clock,"governance", IF Fault = "Original" THEN Period ELSE p.deadline)
    /\ ~(Fault = "LiveOnly" /\ i = 2 /\ t >= 1)
    /\ UNCHANGED <<clock,critical>>
    /\ LET votes == [p.votes EXCEPT ![i] = side]
           turn == Leads(p.votes) # Leads(votes) /\ ~Early(votes)
           margin == Quiet + (Period \div 2) - (t \div 2)
           renew == turn /\ ~(Fault = "OnlyOnce" /\ p.deadline > Period)
           limit == IF renew THEN Min(Cap,Max(p.deadline,t+margin)) ELSE p.deadline
           status == IF Early(votes) THEN Result(votes) ELSE "Open"
       IN p' = Commit(p,[p EXCEPT !.status = status, !.votes = votes,
                            !.deadline = limit,
                            !.previous = IF limit > p.deadline THEN p.deadline ELSE @,
                            !.lastTurn = IF turn THEN t ELSE @,
                            !.votedAfterLoss = @ \/ (i = 2 /\ t >= 1),
                            !.votedAtOldEnd = @ \/ (p.previous > 0 /\ t = p.previous)],
                      TRUE,TRUE)

Finalize ==
    /\ p.status = "Open" /\ t >= p.deadline
    /\ p' = [p EXCEPT !.status = Result(p.votes)]
    /\ UNCHANGED <<clock,critical>>

Next == Tick \/ Finalize \/ (\E i \in 2..5, s \in {"Y","N"} : Vote(i,s))
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Reconstruct the deadline from the last nonterminal lead change. The
\* candidate is monotone in t, and both initial periods are even. Demand
\* each authorized action be enabled, including exactly at an old deadline.
Expected == Min(Cap,Max(Period,Quiet + ((Period+p.lastTurn+1) \div 2)))
PollAvailable ==
    /\ p.deadline = Expected
    /\ (p.status = "Open" => ~Early(p.votes))
    /\ (p.status # "Open" => Early(p.votes) \/ t >= Expected)
    /\ (ENABLED Finalize) <=> (p.status = "Open" /\ t >= Expected)
    /\ \A i \in 2..5, s \in {"Y","N"} :
        (ENABLED Vote(i,s)) <=> (p.status = "Open" /\ t < Expected /\ p.votes[i] = "-")

NeverMotion == ~(~critical /\ p.votedAtOldEnd /\ p.deadline = (11*Day) \div 2
                 /\ p.status = "Rejected" /\ t = p.deadline)
NeverCritical == ~(critical /\ p.votedAtOldEnd /\ p.deadline = (35*Day) \div 4
                   /\ p.status = "Adopted" /\ t = p.deadline)
NeverFrozen == ~(p.votedAfterLoss /\ p.status = "Open" /\ p.deadline > Period)
NeverEarly == ~(~critical /\ p.status = "Adopted" /\ t < p.deadline)
NeverAbstain == ~(critical /\ p.status = "Rejected" /\ Yes(p.votes) = 1 /\ No(p.votes) = 0)
=============================================================================
