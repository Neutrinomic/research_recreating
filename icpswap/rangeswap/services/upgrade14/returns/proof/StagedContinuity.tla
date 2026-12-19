---------------------------- MODULE StagedContinuity -------------------------
EXTENDS Naturals, Sequences
CONSTANT Fault
VARIABLES issue, when, s
vars == <<issue,when,s>>

\* Two authenticated owners on each of three independent ledgers.
\* Two foreign entries precede 126 holes. The pair rows start at 128.
Keys == 1..6
Owner(k) == 1 + ((k-1) % 2)
Ledger(k) == <<"F","F","P0","P0","P1","P1">>[k]
Slot(k) == IF k<=2 THEN k-1 ELSE 128+k-3
Fee(k) == <<4,4,3,3,2,2>>[k]
Block(k) == Owner(k)-1
Receipt(k) ==
    <<Ledger(k),Block(k),"pool",Owner(k),Owner(k),100-Fee(k),Fee(k),
      <<"rsxback1",Slot(k),1>>,700+k>>
History == [k \in Keys |-> IF k \in s.refused THEN <<>> ELSE Receipt(k)]
Peers == <<"V5",17,"pool","P0","P1","F",1,"WithdrawOnly">>
\* A later fee-sized deposit by the first owner did not fund a return.
\* A definitive refusal debited nothing. Each pair ledger also has an
\* ordinary receipt, with a different block from every recovery receipt.
Dust(k) == IF Owner(k)=1 THEN Fee(k) ELSE 0
Accounts == [k \in Keys |-> IF k \in s.refused THEN <<100,0>> ELSE <<Dust(k),100-Fee(k)>>]
Custody == <<Accounts,3000,3500,400,100>>
All == <<1,2,3,4,5,6>>
Init ==
    /\ issue \in {"Clean","Controller","Trust","Creation","UnknownKey","Duplicate",
           "Sent","Disputed","SparseVersion","MissingHistory","DifferentBlock",
           "Staging","Vault","Reserve","SharedBlock","Terms","ExtraKey","Callback"}
    /\ when \in IF issue="Clean" THEN {13} ELSE {13,14}
    /\ \E mixed \in BOOLEAN :
         s=[pc |-> "Scan", build |-> 13, offset |-> 0, seen |-> <<>>, frozen |-> <<>>,
            pending |-> IF mixed THEN {1,3,5} ELSE Keys,
            paid |-> IF mixed THEN {2} ELSE {}, refused |-> IF mixed THEN {4,6} ELSE {},
            resolved |-> {}, sends |-> 6, held |-> 100, again |-> FALSE,
            mismatch |-> FALSE, bad |-> FALSE]
Advance(r) == s'=r /\ UNCHANGED <<issue,when>>
Audit(r,ok) == Advance([r EXCEPT !.bad=(@ \/ ~ok)])
Reject == Advance([s EXCEPT !.pc="Refused"])
Problem == IF s.build=when THEN issue ELSE "Clean"
Open == SelectSeq(All,LAMBDA k : k \in s.pending)

\* Controller queries use physical offsets, even for empty pages. The
\* canister version must be stable within a scan, not equal across KEEP.
Page ==
    LET physical == SelectSeq(Open,LAMBDA k : s.offset<=Slot(k) /\ Slot(k)<s.offset+32)
    IN CASE Problem="UnknownKey" /\ s.offset=128 -> Append(physical,7)
         [] Problem="Duplicate" /\ s.offset=128 -> Append(physical,3)
         [] OTHER -> physical
Scan ==
    /\ s.pc="Scan"
    /\ LET authorized == Problem # "Controller"
           stable == ~(Problem="SparseVersion" /\ s.offset=64)
           last == s.offset=128 \/ (Fault="Sparse" /\ Page = <<>>)
       IN IF (authorized \/ Fault="Authority") /\ stable
          THEN Audit([s EXCEPT !.seen=(@ \o Page), !.offset=IF last THEN @ ELSE @+32,
                               !.pc=IF last THEN "Check" ELSE "Scan"],authorized)
          ELSE Reject

\* The operator can account for every occupied key from the two owners'
\* current rows. Even paid keys retain an independent ledger witness.
Rows == [k \in Keys |-> <<Owner(k),Ledger(k),k>2,1,100,Fee(k),
         CASE k \in s.pending -> "Unknown" [] k \in s.refused -> "Refused" [] OTHER -> "Paid",
         900, Slot(k), 700+k>>]
ObservedRows ==
    CASE Problem="Sent" -> [Rows EXCEPT ![1][7]="Sent"]
      [] Problem="Disputed" -> [Rows EXCEPT ![1][7]="Disputed"]
      [] Problem="Terms" -> [Rows EXCEPT ![5][4]=2]
      [] OTHER -> Rows
LedgerLog ==
    CASE Problem="MissingHistory" -> [History EXCEPT ![5] = <<>>]
      [] Problem="DifferentBlock" -> [History EXCEPT ![5]=Receipt(6)]
      [] OTHER -> History
Occupancy == IF Problem="ExtraKey" THEN <<3,2,2>> ELSE <<2,2,2>>
Ordinary == {<<"P0",2>>,<<"P1",IF Problem="SharedBlock" THEN 0 ELSE 2>>}
Exclusive == \A k \in Keys \ s.refused : <<Ledger(k),Block(k)>> \notin Ordinary
ObservedCustody ==
    CASE Problem="Staging" -> [Custody EXCEPT ![1][3][1]=0]
      [] Problem="Vault" -> [Custody EXCEPT ![2]=3100]
      [] Problem="Reserve" -> [Custody EXCEPT ![5]=0]
      [] OTHER -> Custody
Image == <<Peers,Rows,Open,History,Custody,Occupancy,Ordinary>>
Check ==
    /\ s.pc="Check"
    /\ LET allowed == Problem \notin {"Trust","Creation"}
           complete == s.seen=Open /\ ObservedRows=Rows /\ Occupancy = <<2,2,2>>
                       /\ Problem # "Callback"
           same == LedgerLog=History /\ ObservedCustody=Custody /\ Exclusive
           valid == allowed /\ complete /\ same
       IN IF (allowed \/ Fault="Authority") /\ (complete \/ Fault="Coverage")
             /\ (same \/ Fault="History") /\ (s.build=13 \/ s.frozen=Image)
          THEN Audit([s EXCEPT !.pc=IF s.build=13 THEN "Frozen" ELSE "Live",
                       !.frozen=Image],valid)
          ELSE Reject
Keep ==
    /\ s.pc="Frozen"
    /\ Advance([s EXCEPT !.pc="Scan", !.build=14, !.seen = <<>>, !.offset=0])

\* An evidence hint alone proves nothing. The owner, committed terms,
\* trust version, entry, staging account, memo and exact block must match.
Confirm ==
    /\ s.pc="Live"
    /\ \E k \in Keys, caller \in {1,2}, current \in BOOLEAN :
         \E hint \in {Receipt(k),Receipt(IF Owner(k)=1 THEN k+1 ELSE k-1),
                     [Receipt(k) EXCEPT ![3]="newPool"],[Receipt(k) EXCEPT ![6]=100],
                     [Receipt(k) EXCEPT ![8][3]=2],[Receipt(k) EXCEPT ![9]=7010]} :
           LET proof == hint=Receipt(k) /\ current /\ caller=Owner(k)
               consume == k \in s.pending
           IN IF (proof \/ Fault="Receipt") /\ (consume \/ Fault="Repeat")
              THEN Audit([s EXCEPT !.pending=(@ \ {k}), !.paid=(@ \cup {k}),
                          !.resolved=(@ \cup {k}), !.held=IF Fault="Release" THEN 0 ELSE @],
                         proof /\ consume /\ k \notin s.resolved)
              ELSE Advance([s EXCEPT !.mismatch=(@ \/ ~proof)])
Replay ==
    /\ s.pc="Live"
    /\ Advance([s EXCEPT !.again=TRUE,
         !.sends=IF Fault="Resend" /\ s.pending # {} THEN 7 ELSE @])
Next == Scan \/ Check \/ Keep \/ Confirm \/ Replay \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
ReturnContinuity ==
    /\ ~s.bad /\ s.sends=6 /\ s.held=100
    /\ s.paid \cup s.pending = Keys \ s.refused /\ s.paid \cap s.pending = {}
    /\ s.resolved \subseteq s.paid
    /\ (s.pc="Check" => s.offset=128)
    /\ (s.pc="Frozen" => s.seen=Open /\ Problem="Clean")
    /\ (s.pc="Live" => issue="Clean" /\ s.build=14 /\ s.frozen[5]=Custody)
NeverSparse == ~(s.pc="Scan" /\ s.build=14 /\ s.offset=128 /\ s.seen = <<1>>)
NeverHeld == ~(s.pc="Live" /\ s.pending=Keys /\ s.held=100)
NeverAll == ~(s.pc="Live" /\ s.resolved=Keys /\ s.again /\ s.mismatch)
NeverBlockZero == ~(s.pc="Live" /\ s.resolved={1,3,5} /\ s.pending={} /\ s.refused={4,6})
NeverDispute == ~(s.pc="Refused" /\ Problem="Disputed")
NeverUnlisted == ~(s.pc="Refused" /\ Problem="UnknownKey")
NeverHistory == ~(s.pc="Refused" /\ s.build=14 /\ Problem="MissingHistory")
NeverAuthority == ~(s.pc="Refused" /\ Problem="Trust")
=============================================================================
