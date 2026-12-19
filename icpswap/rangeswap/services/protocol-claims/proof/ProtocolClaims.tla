------------------------- MODULE ProtocolClaims -------------------------
EXTENDS Naturals, Sequences
Q == INSTANCE ICQuery
CONSTANT Bug
VARIABLES history, test, width, s
vars == <<history,test,width,s>>

\* Whole seconds. Time 1 is the first collection. On the second, check
\* one second early, the exact boundary, or immediate retired collection.
Week == 604800
Zero == <<0,0>>
Plus(x,y) == <<x[1]+y[1],x[2]+y[2]>>
Minus(x,y) == <<x[1]-y[1],x[2]-y[2]>>
When(i) == CASE i=0 -> 0
             [] i=2 /\ test="Early" -> Week
             [] i=2 /\ test \in {"Retired","Denied"} -> 2
             [] OTHER -> 1+(i-1)*Week
Earn(i) == IF i=2 /\ test="Empty" THEN Zero ELSE << <<2,3>>,<<5,0>>,<<0,7>>,<<1,1>> >>[i]
Entry(t,p) == [time |-> t, amount0 |-> p[1], amount1 |-> p[2]]
Earned(n) == <<Zero,<<2,3>>,<<7,3>>,<<7,10>>,<<8,11>>>>[n+1]
Gap == IF history="Legacy" THEN 1 ELSE 0
Expected(n) == [j \in 1..n |-> Entry(When(j+Gap),Earn(j+Gap))]
Stopped == test \in {"Early","Wrong","Denied","Failed","Empty"}
Bad == test \in {"BadCursor","BadHigh"}
Init ==
    /\ test \in {"Normal","Retired","Wrong","Early","Denied","Failed","Empty","BadCursor","BadHigh"}
    /\ history \in IF test="Normal" THEN {"Fresh","Legacy","Rebuild"}
                    ELSE IF test="Failed" THEN {"Fresh","Legacy"} ELSE {"Fresh"}
    /\ width \in IF test="Normal" THEN {1,2} ELSE {1}
    /\ LET n == IF history="Fresh" THEN 0 ELSE 1
       IN s=[pc |-> "Start", n |-> n, i |-> n, last |-> When(n), due |-> Zero,
             inventory |-> Minus(<<14,15>>,Earned(n)), credit |-> Earned(n),
             outside |-> Zero, rows |-> <<>>, legacy |-> FALSE,
             high |-> 0, after |-> 0, public |-> <<>>]
Change(x) == s'=x /\ UNCHANGED <<history,test,width>>
\* Upgrade keeps the old credit. Only full replay can reconstruct an amount.
Start ==
    /\ s.pc="Start"
    /\ Change([s EXCEPT !.pc="Earn", !.legacy=(history="Legacy" /\ Bug#"Legacy"),
              !.rows=IF history="Rebuild" THEN <<Entry(1,<<2,3>>)>> ELSE <<>>])
Realize ==
    /\ s.pc="Earn"
    /\ Change([s EXCEPT !.i=@+1, !.due=Earn(s.i+1), !.pc="Collect"])

\* Anyone can trigger. The approved beneficiary is pinned by policy.
\* Failure represents a capacity, inventory or exit-attempt refusal.
Collect ==
    /\ s.pc="Collect"
    /\ LET now == When(s.i)
           second == s.i=2
           pinned == ~(second /\ test="Wrong")
           permitted == ~(second /\ test="Denied")
           retired == test \in {"Retired","Denied"} /\ s.i>=2
           timely == s.last=0 \/ now-s.last>=Week \/ (retired /\ Bug#"Retire")
           ready == s.due#Zero /\ ~(second /\ test="Failed")
           ok == ready /\ ((pinned /\ permitted) \/ Bug="Policy") /\ (timely \/ Bug="Early")
           record == Entry(IF Bug="Stamp" THEN now+1 ELSE now,
                           IF Bug="Amount" THEN <<s.due[1],0>> ELSE s.due)
           accepted == ~(second /\ Stopped)
           high == s.n-Gap
       IN Change([s EXCEPT
          !.n=IF accepted THEN s.i ELSE @,
          !.credit=IF ok /\ Bug#"Credit" THEN Plus(@,s.due) ELSE @,
          !.inventory=IF ok THEN Minus(@,s.due) ELSE @,
          !.last=IF ok THEN now ELSE @, !.due=IF ok THEN Zero ELSE @,
          !.rows=IF ok \/ Bug="Failed" THEN Append(@,record) ELSE @,
          !.pc=IF accepted THEN "Retry" ELSE "Page",
          !.high=IF accepted THEN @ ELSE high])
\* A repeated trigger sees zero due. The fourth claim is interleaved
\* between pages of a scan pinned after three discharges.
Retry ==
    /\ s.pc="Retry"
    /\ Change([s EXCEPT !.pc=IF s.i<3 THEN "Earn" ELSE "Page",
              !.high=IF s.i=3 THEN Len(s.rows) ELSE @,
              !.rows=IF Bug="Replay" THEN Append(@,Entry(s.last,Zero)) ELSE @])

Page ==
    /\ s.pc="Page"
    /\ LET snap == Q!Enter("Spec",[i \in {1} |-> Q!Image(1,TRUE,s.rows)],"query",1,2,"ordinary")
           hi == IF s.after>0 /\ test="BadHigh" THEN Len(snap.work)+1
                 ELSE IF Bug="High" THEN Len(snap.work) ELSE s.high
           offset == IF s.after>0 /\ test="BadCursor" THEN hi+1 ELSE s.after
           valid == offset<=hi /\ hi<=Len(snap.work)
           end == IF offset+width<hi THEN offset+width ELSE hi
           raw == SubSeq(snap.work,offset+1,end)
           page == IF Bug="Reverse" /\ Len(raw)=2 THEN <<raw[2],raw[1]>> ELSE raw
           show == IF Bug="Private" THEN Append(page,"receiver") ELSE page
       IN IF ~valid /\ Bug#"Cursor"
          THEN Change([s EXCEPT !.pc="Rejected",!.public= <<>>,!.after=0])
          ELSE Change([s EXCEPT !.public=@ \o show, !.after=end,
                       !.pc=IF end=hi THEN "Done" ELSE IF s.i=3 THEN "Earn" ELSE "Page"])
Next == Start \/ Realize \/ Collect \/ Retry \/ Page \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

ClaimHistory ==
    /\ s.credit=Earned(s.n) /\ s.inventory=Minus(<<14,15>>,s.credit) /\ s.outside=Zero
    /\ s.due=(IF s.i=s.n THEN Zero ELSE Earn(s.i)) /\ s.last=When(s.n)
    /\ (s.pc#"Start" => s.rows=Expected(s.n-Gap) /\ s.legacy=(Gap=1))
    /\ s.after<=s.high /\ s.public=Expected(s.after)
    /\ (s.pc="Done" => ~Bad /\ s.after=s.high /\ s.high=(IF Stopped THEN 1 ELSE 3)-Gap)
    /\ (s.pc="Rejected" => Bad /\ s.public= <<>>)
NeverBoth == ~(s.pc="Retry" /\ s.i=1 /\ s.credit= <<2,3>>)
NeverBoundary == ~(s.pc="Retry" /\ s.i=2 /\ test="Normal" /\ s.last=Week+1)
NeverRetired == ~(s.pc="Retry" /\ s.i=2 /\ s.last=2)
NeverEarly == ~(s.pc="Done" /\ test="Early")
NeverDenied == ~(s.pc="Done" /\ test="Denied")
NeverEmpty == ~(s.pc="Done" /\ test="Empty")
NeverPinned == ~(s.pc="Done" /\ test="Normal" /\ s.n=4 /\ s.high=3 /\ width=2)
NeverLegacy == ~(s.pc="Done" /\ s.legacy /\ s.high=0)
NeverSuffix == ~(s.pc="Done" /\ s.legacy /\ s.n=4 /\ s.high=2)
NeverReplay == ~(s.pc="Done" /\ history="Rebuild" /\ s.n=4 /\ s.high=3)
NeverInvalid == ~(s.pc="Rejected" /\ test="BadHigh")
=============================================================================
