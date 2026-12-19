------------------------------ MODULE ExitRecovery ----------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES pc, auth, seat, kind, paid, next, seen, ledger, booked, attempts,
          stake, fees, held, funds, council, frozen, visit, readerr, stale
vars == <<pc,auth,seat,kind,paid,next,seen,ledger,booked,attempts,
          stake,fees,held,funds,council,frozen,visit,readerr,stale>>
\* One primary or child withdrawal. Blocks 1 and 2 can be in an archive.
\* A different payment with the same destination can share its second.
\* Position 0 is an absent payment. 4 means a possible but ambiguous debit.
Fee == kind="Fees"
Extra == kind="Extra"
Gross == CASE Fee -> 2 [] Extra -> 3 [] kind="Part" -> 5 [] OTHER -> 10
Initial == IF Extra THEN 0 ELSE 10
Slots == IF Fee THEN 3 ELSE 1
Debit == IF paid \in 1..3 THEN Gross ELSE 0
Init ==
    /\ pc="Held" /\ auth \in {"Owner","Early","Foreign","Route","Changed","Busy"}
    /\ seat \in {"Primary","Child"} /\ kind \in {"Fees","Full","Part","Extra"}
    /\ paid \in 0..4 /\ next=4 /\ seen={} /\ attempts \in 1..2
    /\ ledger=Debit /\ booked=0 /\ stake=Initial /\ fees=(IF Fee THEN 2 ELSE 0)
    /\ held=TRUE /\ funds=Slots /\ council=Slots /\ frozen=10
    /\ visit="Blocked" /\ readerr=FALSE /\ stale=FALSE
Begin ==
    /\ pc="Held" /\ (auth="Owner" \/ auth=Fault)
    /\ pc'="Scan" /\ next'=IF Fault="Tip" THEN 2 ELSE 3
    /\ UNCHANGED <<auth,seat,kind,paid,seen,ledger,booked,attempts,stake,fees,held,
                    funds,council,frozen,visit,readerr,stale>>
Read ==
    /\ pc="Scan" /\ next>0
    /\ LET skip == (Fault="Archive" /\ next=1) \/ (Fault="Cutoff" /\ next=2)
           same == (next=paid /\ ~skip)
       IN /\ next'=next-1 /\ seen'=IF skip THEN seen ELSE seen \cup {next}
          /\ pc'=CASE same \/ Fault="OtherMemo" -> "Matched"
                      [] paid=4 /\ next=2 /\ Fault#"Ambiguous" -> "Stop"
                      [] OTHER -> "Scan"
    /\ UNCHANGED <<auth,seat,kind,paid,ledger,booked,attempts,stake,fees,held,
                    funds,council,frozen,visit,readerr,stale>>
Outage ==
    /\ pc="Scan" /\ next>0 /\ ~readerr /\ readerr'=TRUE
    /\ next'=IF Fault="Gap" THEN next-1 ELSE next
    /\ UNCHANGED <<pc,auth,seat,kind,paid,seen,ledger,booked,attempts,stake,fees,
                    held,funds,council,frozen,visit,stale>>
Concurrent ==
    /\ pc="Scan" /\ paid \in 1..3 /\ ~stale /\ stale'=TRUE /\ pc'="Matched"
    /\ UNCHANGED <<auth,seat,kind,paid,next,seen,ledger,booked,attempts,
                    stake,fees,held,funds,council,frozen,visit,readerr>>
Seal ==
    /\ pc="Matched" /\ pc'="Done" /\ booked'=Gross /\ visit'="Confirmed"
    /\ stake'=(IF Extra THEN 0 ELSE stake-Gross) /\ fees'=0 /\ held'=Fee
    /\ council'=(IF Fee THEN 2 ELSE 0) /\ funds'=council'
    /\ frozen'=IF Fault="Ballot" THEN 0 ELSE frozen
    /\ UNCHANGED <<auth,seat,kind,paid,next,seen,ledger,attempts,readerr,stale>>
Release ==
    /\ ((pc="Scan" /\ (next=0 \/ (attempts=2 /\ Fault="Retry"))) \/
           (pc="Matched" /\ stale /\ Fault="Race"))
    /\ pc'="Free" /\ visit'=IF Fault="Half" THEN "Blocked" ELSE "Declined"
    /\ held'=FALSE /\ council'=0 /\ funds'=IF Fee /\ Fault="Pair" THEN 2 ELSE 0
    /\ stake'=IF Fault="Principal" THEN 0 ELSE stake
    /\ fees'=IF Fault="Debt" THEN 0 ELSE fees
    /\ ledger'=IF Fault="Resend" THEN Gross ELSE ledger
    /\ UNCHANGED <<auth,seat,kind,paid,next,seen,booked,attempts,frozen,readerr,stale>>
Fresh ==
    /\ pc="Free" /\ pc'="New" /\ held'=TRUE /\ funds'=Slots /\ council'=Slots
    /\ visit'="Next"
    /\ UNCHANGED <<auth,seat,kind,paid,next,seen,ledger,booked,attempts,
                    stake,fees,frozen,readerr,stale>>
Replay ==
    /\ pc="New" /\ Fault="Replay" /\ held'=FALSE
    /\ UNCHANGED <<pc,auth,seat,kind,paid,next,seen,ledger,booked,attempts,
                    stake,fees,funds,council,frozen,visit,readerr,stale>>
Next == Begin \/ Read \/ Outage \/ Concurrent \/ Seal \/ Release \/ Fresh \/ Replay \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
ExitRecoverySafe ==
    /\ (pc#"Held" => auth="Owner")
    /\ ledger=Debit /\ booked<=ledger /\ frozen=10 /\ funds=council
    /\ stake+(IF Extra THEN 0 ELSE booked)=Initial
    /\ fees=(IF Fee /\ booked=0 THEN 2 ELSE 0)
    /\ (pc="Done" => booked=Gross /\ visit="Confirmed" /\ held=Fee /\ council=Slots-1)
    /\ (pc \in {"Free","New"} => paid=0 /\ seen=1..3)
    /\ (pc="Free" => ~held /\ visit="Declined" /\ council=0)
    /\ (pc="New" => held /\ visit="Next" /\ council=Slots)
    /\ (pc \in {"Held","Scan","Stop","Matched"} => held /\ visit="Blocked" /\ funds=Slots)
NeverPartial == ~(pc="Done" /\ kind="Part" /\ paid=1 /\ ~stale /\ readerr)
NeverFull == ~(pc="Done" /\ kind="Full" /\ seat="Child" /\ paid=2 /\ ~stale)
NeverPrimary == ~(pc="New" /\ kind="Full" /\ seat="Primary" /\ attempts=2)
NeverFee == ~(pc="Done" /\ Fee /\ held /\ seat="Child")
NeverDebt == ~(pc="New" /\ Fee /\ fees=2 /\ seat="Primary")
NeverSurplus == ~(pc="New" /\ Extra /\ readerr)
NeverStale == ~(pc="Done" /\ stale /\ attempts=2)
NeverAmbiguous == ~(pc="Stop" /\ held)
NeverChild == ~(pc="New" /\ kind="Part" /\ seat="Child" /\ readerr)
=============================================================================
