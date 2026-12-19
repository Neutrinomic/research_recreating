------------------------------ MODULE Exit ------------------------------
EXTENDS Integers, Sequences
IC == INSTANCE ICRules
I == INSTANCE ICIngress
C == INSTANCE ICClock
R == INSTANCE Rechain
CONSTANT Fault
VARIABLE s
vars == <<s>>
Owners == <<"venue">>
\* One modeled unit is 100 ckUSDC atoms. Each reviewed debit includes
\* the pinned 1000 atom fee. The parent and new bid hold include fees.
Approval == [owner |-> 1,exchange |-> 1,old |-> 20,key |-> 21,hold |-> 11011]
NoApproval == [Approval EXCEPT !.key=0]
Payout(n) == [owner |-> 1,exchange |-> 1,key |-> 22,amount |-> n,fee |-> 10]
Large == Payout(4490)
Exact == Payout(3979)
Zero == Payout(0)
Initial == [venue |-> [free |-> 4990,parent |-> 10010,child |-> 0,
    locked |-> 0,decision |-> "empty",transfer |-> Zero]]
D == s.chain.memory.venue
Reduce(owner,d,a) ==
    IF a.op="replace" THEN
       LET free == d.free+d.parent+(IF Fault = "borrow" THEN d.locked ELSE 0)
           q == IF free>=Approval.hold THEN Approval.hold ELSE 0
       IN R!Accept([d EXCEPT !.free=free-q,!.child=q,!.parent=0,
           !.decision=IF q>0 THEN "parked" ELSE IF Fault = "forget" THEN "empty" ELSE "refused"])
    ELSE
       LET q == a.p.amount+(IF Fault = "fee" THEN 0 ELSE a.p.fee)
       IN IF q>d.free /\ Fault # "stale" THEN R!Refuse(6)
          ELSE R!Accept([d EXCEPT !.free=@-q,!.locked=q,!.transfer=a.p])
Scenario(k,ops) == [id |-> k,path |-> ops]
Tests == {
  Scenario("before",<<"drop","empty","retry","review","lock","exitRead","reload","empty">>),
  Scenario("after",<<"send","replace","empty","retry","exact","lock","read","exitRead">>),
  Scenario("first",<<"send","empty","review","lock","replace","read","exitRead">>),
  Scenario("second",<<"send","review","replace","denied","read">>),
  Scenario("reverse",<<"send","review","lock","exitRead","empty","replace","read">>),
  Scenario("owner",<<"drop","foreign","otherExchange","oldKey","sameKey","over","review","overwrite","lock">>),
  Scenario("trap",<<"send","trap","empty","review","lock","exitRead","empty">>),
  Scenario("lostExit",<<"send","review","reload","emptyExit","wrongExit","replace","read","emptyExit">>),
  Scenario("late",<<"send","replace","different","empty","reload","read">>)}
Init ==
    \E test \in Tests :
    s=[test |-> test,pc |-> 1,chain |-> R!Start(Initial),clock |-> C!Start({"venue"},1),
        ingress |-> I!Entry(40),attempts |-> 0,slot |-> Approval,backup |-> Approval,
        known |-> "empty",payment |-> Zero,expectedPayment |-> Zero,ok |-> TRUE]
More == s.pc<=Len(s.test.path)
Op == s.test.path[s.pc]
Tick == C!Advance(s.clock,"venue",s.pc+1)
Now == C!Now(Tick,"venue")
Advance == [s EXCEPT !.clock=Tick,!.pc=@+1]
\* One original approval. It may never reach the subnet. Status actions
\* have no path to a fresh instruction.
Send ==
    /\ More /\ Op \in {"send","drop"}
    /\ s'=[Advance EXCEPT !.attempts=@+1,
            !.ingress=IF Op="send" THEN I!Receive(@,Now) ELSE @]
Retry ==
    /\ More /\ Op="retry"
    /\ s'=[Advance EXCEPT !.attempts=IF Fault = "reissue" THEN @+1 ELSE @]
Reload ==
    /\ More /\ Op="reload"
    /\ s'=[Advance EXCEPT !.backup=IF Fault = "reload" THEN NoApproval ELSE @]
\* A returned decision must match the complete approval. The symbol
\* different stands for conflicting scope or terms. Empty reads can lag.
Read ==
    /\ More /\ Op \in {"empty","read","different"}
    /\ LET seen == IF Op="empty" THEN "empty" ELSE D.decision
           valid == (seen#"empty" \/ Fault = "blank") /\ (Op#"different" \/ Fault = "terms")
       IN s'=[Advance EXCEPT !.known=IF valid THEN seen ELSE @,
            !.slot=IF valid THEN NoApproval ELSE @,!.backup=IF valid THEN NoApproval ELSE @,
            !.payment=IF valid /\ Fault = "dropExit" THEN Zero ELSE @,
            !.ok=@ /\ valid=(Op="read")]
Request ==
    /\ More /\ Op \in {"replace","trap"}
    /\ LET a == [op |-> "replace",t |-> Now]
           e == I!Start(s.ingress,Now)
           r == R!Dispatch(s.chain,Owners,a,Reduce,TRUE,FALSE)
           trap == Op="trap"
           next == IC!Commit(s.chain,r.state,~trap \/ Fault = "trap",TRUE)
           response == I!Respond(e,Now,IF trap THEN "rejected" ELSE "replied",next.memory.venue.decision)
           expected == IF trap THEN s.chain
             ELSE [s.chain EXCEPT !.history=Append(@,a),
               !.memory.venue.parent=0,!.memory.venue.child=IF D.locked=0 THEN 11011 ELSE 0,
               !.memory.venue.free=IF D.locked=0 THEN 3989 ELSE 10500,
               !.memory.venue.decision=IF D.locked=0 THEN "parked" ELSE "refused"]
       IN s'=[Advance EXCEPT !.chain=next,!.ingress=I!Forget(response),
            !.ok=@ /\ R!Frame(s.chain,Owners,a,r) /\ next=expected]
Candidate ==
    CASE Op="foreign" -> [Large EXCEPT !.owner=2]
      [] Op="otherExchange" -> [Large EXCEPT !.exchange=2]
      [] Op="oldKey" -> [Large EXCEPT !.key=20]
      [] Op="sameKey" -> [Large EXCEPT !.key=21]
      [] Op="over" -> Payout(4981)
      [] Op \in {"exact","overwrite"} -> Exact
      [] OTHER -> Large
Review ==
    /\ More /\ Op \in {"review","exact","foreign","otherExchange","oldKey","sameKey","over","overwrite"}
    /\ LET p == Candidate
           valid == /\ s.payment=Zero \/ Fault = "overwrite"
                    /\ p.owner=s.slot.owner \/ Fault = "owner"
                    /\ p.exchange=s.slot.exchange \/ Fault = "exchange"
                    /\ p.key#s.slot.key \/ Fault = "key"
                    /\ p.key#s.slot.old \/ Fault = "old"
                    /\ p.amount+p.fee<=D.free \/ Fault = "over"
       IN s'=[Advance EXCEPT !.payment=IF valid THEN p ELSE @,
            !.expectedPayment=CASE Op="review" -> Large [] Op="exact" -> Exact [] OTHER -> @,
            !.slot=IF valid /\ Fault = "drop" THEN NoApproval ELSE @,
            !.ok=@ /\ valid=(Op \in {"review","exact"})]
\* Exit admission is rechecked at the IC commit point. A payment remains
\* locked until a separate settlement operation outside this model.
Reserve ==
    /\ More /\ Op \in {"lock","denied"}
    /\ LET a == [op |-> "exit",t |-> Now,p |-> s.payment]
           e == I!Start(I!Receive(I!Entry(40),Now),Now)
           r == R!Dispatch(s.chain,Owners,a,Reduce,TRUE,FALSE)
           next == IC!Commit(s.chain,r.state,TRUE,TRUE)
           code == IF r.kind="refusal" THEN r.reason ELSE 0
           response == I!Forget(I!Respond(e,Now,"replied",code))
           q == IF s.payment=Large THEN 4500 ELSE 3989
           expected == IF Op="denied" THEN s.chain ELSE
              [s.chain EXCEPT !.history=Append(@,a),!.memory.venue.locked=q,
               !.memory.venue.free=@-q,!.memory.venue.transfer=s.payment]
       IN s'=[Advance EXCEPT !.chain=next,
            !.ok=@ /\ R!Frame(s.chain,Owners,a,r) /\ next=expected /\ response.status="done"
                   /\ code=(IF Op="denied" THEN 6 ELSE 0)]
ExitRead ==
    /\ More /\ Op \in {"exitRead","emptyExit","wrongExit"}
    /\ LET seen == CASE Op="emptyExit" -> Zero
                     [] Op="wrongExit" -> [s.payment EXCEPT !.amount=@+1]
                     [] OTHER -> D.transfer
           valid == (seen#Zero /\ seen=s.payment)
                  \/ (Op="emptyExit" /\ Fault = "emptyExit")
                  \/ (Op="wrongExit" /\ Fault = "wrongExit")
       IN s'=[Advance EXCEPT !.payment=IF valid THEN Zero ELSE @,
            !.expectedPayment=IF Op="exitRead" THEN Zero ELSE @,
            !.slot=IF valid /\ Fault = "clear" THEN NoApproval ELSE @,
            !.ok=@ /\ valid=(Op="exitRead")]
Next == Send \/ Retry \/ Reload \/ Read \/ Request \/ Review \/ Reserve \/ ExitRead \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
ExitSafety ==
    /\ s.ok /\ R!Replays(Initial,Owners,Reduce,s.chain)
    /\ D.free+D.parent+D.child+D.locked=15000 /\ D.free>=0
    /\ (D.decision="empty" <=> D.parent=10010)
    /\ (D.decision="refused" => D.child=0 /\ D.locked=4500)
    /\ (D.decision="parked" => D.child=11011)
    /\ s.attempts=IF s.pc=1 THEN 0 ELSE 1
    /\ s.payment=s.expectedPayment
    /\ s.slot=s.backup
    /\ IF s.known="empty" THEN s.slot=Approval ELSE s.known=D.decision /\ s.slot=NoApproval
Done(k) == s.test.id=k /\ ~More
NeverBefore == ~Done("before")
NeverAfter == ~Done("after")
NeverFirst == ~Done("first")
NeverSecond == ~Done("second")
NeverReverse == ~Done("reverse")
NeverOwner == ~Done("owner")
NeverTrap == ~Done("trap")
NeverLostExit == ~Done("lostExit")
NeverLate == ~Done("late")
=============================================================================
