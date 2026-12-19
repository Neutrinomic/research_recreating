----------------------------- MODULE RankedPass -----------------------------
EXTENDS Naturals, Sequences, FiniteSets
R == INSTANCE Rechain
Q == INSTANCE OwnerOrdered

CONSTANT Fault
VARIABLES depth, tier, channel, accepted, chain, restarted
vars == <<depth, tier, channel, accepted, chain, restarted>>

\* Tickets are immutable server acceptance sequence numbers. All bids are
\* for one lot at 101, competing for one or two lots offered at 100.
\* One successful dispatch at time 3. Ticket 3 is an internal order.
DispatchAt == 3
Initial == [pass |-> [frozen |-> {}, cursor |-> <<>>, asks |-> depth,
                       state |-> <<"staged","staged","staged","absent">>]]
Init ==
    /\ depth \in {1, 2}
    /\ tier \in {<<0, 2, 3, 0>>, <<2, 0, 3, 0>>}
    /\ channel \in {<<"web","api","internal","web">>,
                     <<"api","web","internal","web">>}
    /\ accepted \in {<<1, b, c, 4>> : b \in {1, 2}, c \in {2, 3}}
    /\ chain = R!Start(Initial)
    /\ restarted = "no"

\* A single visit is the work budget per service turn. Page continues
\* strictly after the last ticket, even if its owner has since departed.
Before(i, j) ==
    CASE Fault = "tier" /\ tier[i] # tier[j] -> tier[i] > tier[j]
      [] Fault = "channel" /\ (channel[i] = "api") # (channel[j] = "api")
         -> channel[i] = "api"
      [] OTHER -> i < j
Page(m) == Q!Page(m.frozen, Before, m.cursor, 1)
Release(m, i) ==
    LET skip == m.state[i] = "cancelled" /\ Fault # "ignoreCancel"
        fill == ~skip /\ m.asks > 0
    IN [m EXCEPT !.cursor = <<i>>,
                 !.state[i] = IF skip THEN @ ELSE IF fill THEN "filled" ELSE "resting",
                 !.asks = IF fill THEN @ - 1 ELSE @]
Reduce(owner, m, a) ==
    CASE a.kind = "freeze" ->
         R!Accept([m EXCEPT !.frozen =
                    {i \in 1..3 : accepted[i] < DispatchAt
                                  \/ (Fault = "equal" /\ accepted[i] = DispatchAt)}])
      [] a.kind = "withdraw" ->
         IF m.state[a.id] = "staged"
         THEN R!Accept([m EXCEPT !.state[a.id] = "cancelled"])
         ELSE R!Refuse("terminal")
      [] a.kind = "arrival" ->
         R!Accept([m EXCEPT !.state[4] = "staged",
                             !.frozen = IF Fault = "append" THEN @ \cup {4} ELSE @])
      [] a.kind = "visit" ->
         IF Page(m) = <<a.id>> THEN R!Accept(Release(m, a.id))
         ELSE R!Refuse("stale cursor")
Apply(c, a) == R!Dispatch(c, <<"pass">>, a, Reduce, TRUE, FALSE).state
Turn(kind, id) ==
    /\ chain' = Apply(chain, [kind |-> kind, id |-> id])
    /\ UNCHANGED <<depth, tier, channel, accepted, restarted>>
M == chain.memory.pass
Active == M.frozen # {}
Visits == SelectSeq(chain.history, LAMBDA a : a.kind = "visit")
Withdrawals == SelectSeq(chain.history, LAMBDA a : a.kind = "withdraw")

Freeze == ~Active /\ Turn("freeze", 0)
\* A withdrawal here represents an already authorized cancellation.
\* Eligibility under commitment and expiry rules is checked separately.
Cancel ==
    /\ Active /\ Len(Withdrawals) = 0
    /\ \E i \in M.frozen : M.state[i] = "staged" /\ Turn("withdraw", i)
Arrive == M.cursor = <<1>> /\ M.state[4] = "absent" /\ Turn("arrival", 4)
Service ==
    /\ Page(M) # <<>>
    /\ (M.asks > 0 \/ Fault # "dry")
    /\ Turn("visit", Page(M)[1])

\* Restart between pages using only the initial image and recorded actions.
RECURSIVE Recover(_)
Recover(n) == IF n = 0 THEN R!Start(Initial)
              ELSE Apply(Recover(n - 1), chain.history[n])
Restart ==
    /\ restarted = "no" /\ M.cursor = <<1>> /\ M.state[4] = "staged"
    /\ chain' = Recover(Len(chain.history) - (IF Fault = "truncate" THEN 1 ELSE 0))
    /\ restarted' = IF chain' = chain THEN "ok" ELSE "changed"
    /\ UNCHANGED <<depth, tier, channel, accepted>>

Next == Freeze \/ Cancel \/ Arrive \/ Service \/ Restart \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Serviced == Spec /\ WF_vars(Service)

\* Independent oracle. Given the two fixture timestamps for ticket 3,
\* enumerate exactly who is due. Count non-cancelled predecessors rather
\* than using the comparator, selected page, cursor or available offers.
Due == IF accepted[3] = 2 THEN 1..3 ELSE 1..2
Cancelled(i) == \E j \in DOMAIN Withdrawals : Withdrawals[j].id = i
N == Len(Visits)
Expected(i) ==
    IF Cancelled(i) THEN "cancelled"
    ELSE IF i > N THEN "staged"
    ELSE IF Cardinality({j \in 1..i : ~Cancelled(j)}) <= depth THEN "filled"
         ELSE "resting"
FairRelease ==
    /\ restarted # "changed"
    /\ M.frozen = (IF Len(chain.history) = 0 THEN {} ELSE Due)
    /\ N <= Cardinality(Due) /\ M.cursor = (IF N = 0 THEN <<>> ELSE <<N>>)
    /\ \A i \in DOMAIN Visits : Visits[i].id = i
    /\ \A i \in 1..3 : M.state[i] = Expected(i)
    /\ M.state[4] = IF \E j \in DOMAIN chain.history : chain.history[j].kind = "arrival"
                     THEN "staged" ELSE "absent"
    /\ M.asks + Cardinality({i \in 1..4 : M.state[i] = "filled"}) = depth
    /\ R!Replays(Initial, <<"pass">>, Reduce, chain)

Done == N = Cardinality(Due) /\ (\A i \in Due : M.state[i] # "staged")
DrainsPass == Active ~> Done

\* Witnesses use the same opposing liquidity and timestamps while
\* independently swapping channel and earned level for tickets 1 and 2.
Contest == Done /\ depth = 1 /\ accepted[2] = 1 /\ accepted[3] = 3
           /\ M.state[1] = "filled" /\ M.state[2] = "resting" /\ M.state[3] = "staged"
NeverWebLow == ~(Contest /\ channel[1] = "web" /\ tier[1] = 0)
NeverWebHigh == ~(Contest /\ channel[1] = "web" /\ tier[1] = 2)
NeverApiLow == ~(Contest /\ channel[1] = "api" /\ tier[1] = 0)
NeverApiHigh == ~(Contest /\ channel[1] = "api" /\ tier[1] = 2)
NeverInternalLast == ~(Done /\ depth = 2 /\ accepted[3] = 2 /\
                       M.state[1] = "filled" /\ M.state[2] = "filled" /\ M.state[3] = "resting")
NeverHeadExit == ~(Done /\ depth = 1 /\ M.state[1] = "cancelled" /\ M.state[2] = "filled")
NeverResumed == ~(Done /\ restarted = "ok" /\ depth = 2 /\ accepted[3] = 3
                  /\ M.state = <<"filled","filled","staged","staged">>)
NeverNoDepth == ~(Done /\ restarted = "ok" /\ depth = 1
                  /\ M.state = <<"filled","resting","resting","staged">>)
=============================================================================
