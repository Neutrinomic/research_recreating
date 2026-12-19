------------------------------ MODULE Activity ------------------------------
EXTENDS Naturals, Sequences
CONSTANT Fault
VARIABLES who, raw, limit, pendingOnly, phase, extended, caps,
          seen, emitted, looked, start
v == <<who, raw, limit, pendingOnly, phase, extended, caps,
       seen, emitted, looked, start>>

\* Three ID sequences, with ordinary gaps and colliding renewal IDs.
\* A row is <<owner, lane, request ID, settled>>. Index = slot + 1.
\* Lane 1 ordinary, lane 2 zero_for_one true, lane 3 false.
Rows == << <<"Ada",1,1,TRUE>>, <<"Bo",1,1,TRUE>>,
           <<"Ada",1,4,TRUE>>, <<"Bo",1,4,TRUE>>,
           <<"Ada",2,1,TRUE>>, <<"Bo",1,7,TRUE>>,
           <<"Ada",1,7,TRUE>>, <<"Ada",2,2,FALSE>>,
           <<"Ada",3,1,TRUE>>,
           <<"Bo",3,1,FALSE>>, <<"Ada",3,2,FALSE>> >>
Initial == 9
Lanes == 1..3
Top == <<7,7,7>>
Inputs == {<<>>, <<0,0,0>>, <<3,1,1>>, <<0,1,1>>, <<7,0,0>>, <<7,7>>}
Valid == Len(raw) \in {0,3} /\ limit \in 1..2
Request == IF Len(raw) = 3 THEN raw ELSE Top
Count == IF extended THEN Len(Rows) ELSE Initial
Visible(i) == ~pendingOnly \/ ~Rows[i][4]
Fits(i,c) == Rows[i][3] <= c[Rows[i][2]]

\* Independent reference: descend through physical slots in the original view.
Positions(n) == [i \in 1..n |-> n+1-i]
Keep(i,c) == Rows[i][1] = who /\ Fits(i,c)
Expected == SelectSeq(Positions(Initial), LAMBDA i : Keep(i, Request))
Remaining == SelectSeq(Positions(Count), LAMBDA i : Keep(i, caps))
Max(s) == IF s = {} THEN 0 ELSE CHOOSE i \in s : \A j \in s : i >= j
Id(i) == IF i=0 THEN 0 ELSE Rows[i][3]

\* Implementation abstraction: reverse per-lane request-ID lookups, then
\* compare the *transaction numbers* of the three heads, never their IDs.
Lane(l) == {i \in 1..Count : Rows[i][2] = l /\ Fits(i,caps)
                                 /\ (Rows[i][1] = who \/ Fault = "Leak")}
HeadId(l) == Max({Id(i) : i \in Lane(l)})
Front(l) == Max({i \in Lane(l) : Id(i) = HeadId(l)})
Heads == {Front(l) : l \in Lanes}
Pick == IF Fault = "TopId"
        THEN Max({i \in Heads : Id(i) = Max({Id(j) : j \in Heads})})
        ELSE Max(Heads)
Backfill == [l \in Lanes |-> HeadId(l)]

Init ==
    /\ who \in {"Ada","Bo","Guest"} /\ raw \in Inputs
    /\ limit \in 0..3 /\ pendingOnly \in BOOLEAN
    /\ phase = "begin" /\ extended = FALSE /\ caps = Request
    /\ seen = <<>> /\ emitted = <<>> /\ looked = 0 /\ start = 0
Open ==
    /\ phase = "begin"
    /\ phase' = IF Valid \/ Fault = "Malformed" THEN "scan" ELSE "reject"
    /\ UNCHANGED <<who,raw,limit,pendingOnly,extended,caps,seen,emitted,looked,start>>
Inspect ==
    /\ phase = "scan" /\ looked < limit /\ Pick > 0
    /\ LET i == Pick
           l == Rows[i][2]
           consume == Fault # "Reuse" \/ Visible(i)
       IN /\ caps' = [caps EXCEPT ![l] = IF consume THEN Id(i)-1 ELSE Id(i)]
          /\ seen' = Append(seen,i)
          /\ emitted' = IF Visible(i)
                          THEN Append(emitted,IF Fault = "Slot" THEN i-1 ELSE i)
                          ELSE emitted
          /\ looked' = IF Fault = "VisibleBudget" /\ ~Visible(i) THEN looked ELSE looked+1
    /\ UNCHANGED <<who,raw,limit,pendingOnly,phase,extended,start>>
Finish ==
    /\ phase = "scan" /\ (looked = limit \/ Pick = 0)
    /\ LET empty == SelectSeq(SubSeq(seen,start+1,Len(seen)),LAMBDA i : Visible(i)) = <<>>
       IN phase' = IF Pick = 0 \/ (Fault = "EndOnEmpty" /\ empty) THEN "done" ELSE "between"
    /\ caps' = IF Fault = "CarryRaw" THEN caps ELSE Backfill
    /\ UNCHANGED <<who,raw,limit,pendingOnly,extended,seen,emitted,looked,start>>
Resume ==
    /\ phase = "between" /\ phase' = "scan"
    /\ extended' \in (IF extended THEN {TRUE} ELSE BOOLEAN)
    /\ start' = Len(seen) /\ looked' = 0
    /\ UNCHANGED <<who,raw,limit,pendingOnly,caps,seen,emitted>>
Next == Open \/ Inspect \/ Finish \/ Resume \/ UNCHANGED v
Spec == Init /\ [][Next]_v
BoundedMerge ==
    /\ (phase # "begin" => ((phase = "reject") = ~Valid))
    /\ (phase \in {"scan","between","done"} =>
          /\ seen \o Remaining = Expected
          /\ emitted = SelectSeq(seen, LAMBDA i : Visible(i))
          /\ looked = Len(seen) - start /\ looked \in 0..limit
          /\ (phase = "done" => seen = Expected)
          /\ (phase = "between" => (Remaining # <<>> /\ looked = limit)))
NeverCollision == ~(phase = "done" /\ who = "Ada" /\ emitted = <<9,8,7,5,3,1>>)
NeverSparse == ~(phase = "done" /\ raw = <<3,1,1>> /\ emitted = <<9,5,1>>)
NeverEmpty == ~(phase = "between" /\ emitted = <<>> /\ pendingOnly /\ looked = 1 /\ caps = <<7,2,0>>)
NeverPending == ~(phase = "done" /\ who = "Ada" /\ pendingOnly /\ emitted = <<8>>)
NeverExhausted == ~(phase = "done" /\ raw = <<0,0,0>> /\ seen = <<>>)
NeverRefused == ~(phase = "reject" /\ raw = <<7,7>> /\ limit = 2)
NeverGuest == ~(phase = "done" /\ who = "Guest" /\ seen = <<>>)
NeverAppend == ~(phase = "done" /\ extended /\ who = "Bo" /\ emitted = <<6,4,2>>)
=============================================================================
