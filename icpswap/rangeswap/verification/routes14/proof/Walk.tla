------------------------------ MODULE Walk ------------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES phase, low, full, logical, seed, registry, floor, completed, pending
vars == <<phase,low,full,logical,seed,registry,floor,completed,pending>>
N == 128
End == 2*N
Min(a,b) == IF a <= b THEN a ELSE b
Max(a,b) == IF a >= b THEN a ELSE b
Bound == IF Fault = "Narrow" THEN End % 256 ELSE End
Offset == IF full THEN End ELSE low
OldFloor(n) == Max(0,n-128)
CurrentFloor(n) == Max(OldFloor(seed),n-512)

\* A constructive, fixed full table. For each of 127 distinct X tokens
\* use a listed X/ICP pool, then one ICS/ICP pool, all at 3,000 ppm.
\* In the registry case the 127th X pool instead repeats X0 at tier 500.
\* Even offsets are token0. Include all claims and both optional phases.
Other == IF registry THEN 126 ELSE 127
Commands == End + Other + 2
Eligible(p,i) ==
    CASE p = 1 -> TRUE
      [] p = 3 -> i % 2 = 0 /\ i < 2*Other
      [] p = 4 -> i = End-1
      [] p = 5 -> i = End-2
      [] OTHER -> FALSE
Expected(p,i) ==
    CASE p = 1 -> i
      [] p = 2 -> End
      [] p = 3 -> End + Min(Other,(i+1) \div 2)
      [] p = 4 -> End + Other + IF i = End THEN 1 ELSE 0
      [] p = 5 -> End + Other + 1 + IF i >= End-1 THEN 1 ELSE 0
      [] p = 0 -> Commands
Init ==
    /\ seed \in {0,300} /\ completed = seed /\ registry \in BOOLEAN
    /\ floor = OldFloor(seed)
    /\ phase = 1 /\ low = 0 /\ full = FALSE /\ logical = 0 /\ pending = FALSE
Select ==
    /\ ~pending /\ phase \in {1,3,4,5} /\ Offset < Bound
    /\ LET hit == Eligible(phase,Offset)
           stop == hit /\ phase >= 4
           next == IF stop THEN Bound ELSE Offset+1
       IN /\ pending' = hit
          /\ logical' = IF stop THEN End ELSE logical+1
          /\ full' = (next = End /\ Fault # "DropEnd")
          /\ low' = IF Fault = "ExposeWrap" THEN next % 256 ELSE Min(255,next)
    /\ UNCHANGED <<phase,seed,registry,floor,completed>>
FinishCommand ==
    /\ pending /\ completed' = completed+1 /\ pending' = FALSE
    /\ floor' = Max(IF Fault = "Resurrect" THEN 0 ELSE floor,completed' - (IF Fault = "OldWindow" THEN 128 ELSE 512))
    /\ UNCHANGED <<phase,low,full,logical,seed,registry>>
Advance ==
    /\ ~pending /\ phase # 0 /\ (phase = 2 \/ Offset = Bound)
    /\ phase' = IF phase = 5 THEN 0 ELSE phase+1
    /\ low' = 0 /\ full' = FALSE /\ logical' = 0
    /\ UNCHANGED <<seed,registry,completed,pending,floor>>
Next == Select \/ FinishCommand \/ Advance \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
ValidWalk ==
    /\ logical \in 0..End /\ Offset = logical
    /\ low = Min(logical,255) /\ full = (logical = End)
    /\ completed + (IF pending THEN 1 ELSE 0) = seed + Expected(phase,logical)
    /\ floor = CurrentFloor(completed)
    /\ floor <= seed /\ completed - floor <= 512
NeverLastSide == ~(phase = 1 /\ Offset = 255 /\ ~pending /\ low = 255)
NeverEnd == ~(phase = 1 /\ Offset = 256 /\ ~pending /\ low = 255)
NeverWait == ~(phase = 2 /\ completed = seed+256)
NeverFinalPay == ~(phase = 5 /\ pending /\ Offset = End)
NeverFull == ~(phase = 0 /\ completed = 385 /\ floor = 0)
NeverRegistry == ~(phase = 0 /\ registry /\ completed = 684 /\ floor = 172)
NeverRetained == ~(phase = 0 /\ completed = 685 /\ floor = 173)
=============================================================================
