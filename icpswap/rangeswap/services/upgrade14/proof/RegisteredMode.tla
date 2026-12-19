--------------------------- MODULE RegisteredMode ---------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES mode, used, phase
vars == <<mode, used, phase>>
\* Mirror the view's ability to restore the number and the independent
\* policy predicate for unblocked authenticated users on an active pool.
CanRestore == CASE mode = 0 -> used < 252
                [] mode = 1 -> used < 254
                [] OTHER    -> TRUE
Roles == {"Trader","Creator","Allow","Admin"}
CanEnter(u,m,k) ==
    /\ m # 2 /\ k < 254
    /\ (m=0 \/ u \in {"Allow","Admin"} \/ (k=0 /\ u="Creator"))
After == IF mode=2 THEN used ELSE used+2
\* Equality of numeric mode alone would consume the creator privilege at
\* zero, or disable allowlisted and administrative entry at 254.
Filter ==
    /\ CanRestore \/ Fault="NoBudget"
    /\ mode # 1 \/ used # 0 \/ Fault="Creator"
    /\ mode # 1 \/ used < 252 \/ Fault="Exemptions"
\* Real transition guard independent of the reported restoration allowance.
Change(m,k,n) ==
    /\ m # n /\ k < 255 /\ (k < 253 \/ n # 0)
    /\ (k # 253 \/ m=2 \/ n=2) /\ (k # 254 \/ n=1)
Possible == mode=2 \/ (Change(mode,used,2) /\ Change(2,used+1,mode))
Init == mode \in 0..2 /\ used \in 0..255 /\ phase = "Review"
Next ==
    \/ /\ phase="Review" /\ phase' = IF Filter THEN "Admit" ELSE "Hold"
       /\ UNCHANGED <<mode,used>>
    \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SameAccess ==
    phase="Admit" =>
        /\ Possible /\ After <= 255
        /\ \A role \in Roles : CanEnter(role,mode,used) = CanEnter(role,mode,After)
NeverLastOpen == ~(phase="Admit" /\ mode=0 /\ used=251)
NeverLastRestricted == ~(phase="Admit" /\ mode=1 /\ used=251)
NeverNoWrite == ~(phase="Admit" /\ mode=2 /\ used=255)
NeverCreator == ~(phase="Hold" /\ mode=1 /\ used=0 /\ CanRestore)
NeverExemption == ~(phase="Hold" /\ mode=1 /\ used=252 /\ CanRestore)
NeverFull == ~(phase="Hold" /\ mode=0 /\ used=252 /\ ~CanRestore)
=============================================================================
