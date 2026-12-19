----------------------------- MODULE RemainderVote -----------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES entry, current, saved, state, upgraded, event
vars == <<entry,current,saved,state,upgraded,event>>

\* Unit 1 is the smallest ledger fee. The rejection charge is 2.
\* A normal position starts at 10. A dissolved withdrawal can leave
\* less. Test eligibility in pre-bonus units with the qualifying lock.
Position(s,f,t,b) == [stake |-> s, fees |-> f, enoughTime |-> t, busy |-> b]
Samples == {Position(10,0,TRUE,FALSE),Position(10,2,TRUE,FALSE),
            Position(5,0,TRUE,FALSE),Position(5,2,TRUE,FALSE),
            Position(3,0,TRUE,FALSE),Position(2,0,TRUE,FALSE),
            Position(5,0,FALSE,FALSE),Position(5,0,TRUE,TRUE),Position(0,0,TRUE,FALSE)}
Effective(n) == n.stake-n.fees
Value(n,include) ==
    IF n.stake>0 /\ (include \/ n.stake>=10) /\ n.enoughTime /\ ~n.busy
    THEN Effective(n) ELSE 0
Expected == Value(entry.n,entry.motion /\ entry.fresh)
Eligible == Expected>0 /\ Effective(entry.n)>3
Init ==
    /\ entry \in [n:Samples, motion:BOOLEAN, fresh:BOOLEAN]
    /\ current=entry.n /\ saved=99 /\ state="Building"
    /\ upgraded=entry.fresh /\ event="Start"

Compute(n) ==
    LET include == (entry.motion \/ Fault="Critical") /\
                     (IF Fault="Current" THEN upgraded ELSE entry.fresh) /\ Fault#"Missing"
        ok == (include \/ n.stake>=10) /\ n.stake>0 /\
              (n.enoughTime \/ Fault="Short") /\ (~n.busy \/ Fault="Busy")
    IN IF ok THEN IF Fault="Fees" THEN n.stake ELSE Effective(n) ELSE 0
Upgrade ==
    /\ ~upgraded /\ upgraded'=TRUE /\ UNCHANGED <<current,saved,state,event>>
Edit(n) ==
    /\ event="Start" /\ n#current /\ current'=n /\ event'="Edited"
    /\ saved'=IF state="Building" /\ Fault#"Preimage" THEN Compute(current) ELSE saved
    /\ UNCHANGED <<state,upgraded>>
Publish(fits) ==
    /\ state="Building" /\ event#"Refused"
    /\ LET weight == IF saved#99 /\ Fault#"Rewrite" THEN saved ELSE Compute(current)
       IN saved'=IC!Commit(saved,weight,TRUE,fits \/ Fault="Trap")
    /\ state'=IF fits THEN "Open" ELSE state
    /\ event'=IF fits THEN event ELSE "Refused"
    /\ UNCHANGED <<current,upgraded>>
Ballot ==
    /\ state="Open"
    /\ state'=IF saved>0 \/ Fault="Zero" THEN "Voted" ELSE "Rejected"
    /\ UNCHANGED <<current,saved,event,upgraded>>
Next ==
    /\ UNCHANGED entry
    /\ \/ Upgrade \/ Publish(TRUE) \/ Publish(FALSE) \/ Ballot
       \/ \E n \in {Position(10,0,TRUE,FALSE),Position(0,0,TRUE,FALSE)}: Edit(n)
       \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Propose == Compute(entry.n)>0 /\ (Effective(entry.n)>3 \/ Fault="Dust")
RemainderSafe ==
    /\ saved=99 \/ saved=Expected
    /\ state#"Building" => saved#99
    /\ state="Voted" => Expected>0
    /\ state="Rejected" => Expected=0
    /\ event="Refused" /\ current=entry.n => saved=99
    /\ state#"Building" => Propose=Eligible
NeverVoice == ~(state="Voted" /\ entry.n.stake=5 /\ saved=5)
NeverDust == ~(state="Voted" /\ saved=2 /\ ~Propose)
NeverFull == ~(state="Voted" /\ saved=5 /\ Propose)
NeverOld == ~(~entry.fresh /\ upgraded /\ entry.motion /\ entry.n.stake=5 /\ state="Rejected" /\ entry.n.enoughTime /\ ~entry.n.busy)
NeverProtected == ~(entry.fresh /\ ~entry.motion /\ state="Rejected" /\ entry.n=Position(5,0,TRUE,FALSE))
NeverFee == ~(entry.motion /\ saved=3 /\ ~Propose /\ entry.n.fees=2)
NeverExit == ~(state="Voted" /\ saved=5 /\ current.stake=0)
NeverTopUp == ~(state="Voted" /\ saved=5 /\ current.stake=10)
NeverRestart == ~(event="Refused" /\ state="Building" /\ saved=99 /\ Expected=5)
NeverShort == ~(state="Rejected" /\ entry.fresh /\ entry.motion /\ ~current.enoughTime)
NeverBusy == ~(state="Rejected" /\ entry.fresh /\ entry.motion /\ current.busy)
NeverOrdinary == ~(state="Voted" /\ saved=8 /\ ~entry.motion)
=============================================================================
