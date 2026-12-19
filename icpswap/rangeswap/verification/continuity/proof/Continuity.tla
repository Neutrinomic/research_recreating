--------------------------- MODULE Continuity ---------------------------
EXTENDS Naturals
CONSTANT Bug
VARIABLES mode, changes, role, retired, attempts, exposed
v == <<mode, changes, role, retired, attempts, exposed>>
Init == /\ mode=1 /\ changes=0 /\ role="None" /\ retired=FALSE
        /\ attempts=0 /\ exposed=FALSE
CanEnter ==
   /\ ~retired /\ role # "Deny" /\ mode # 2 /\ changes < 5
   /\ (mode=0 \/ role="Allow" \/ changes=0 \/ Bug="Permanent")
Change(to) ==
   /\ mode # to /\ changes<6 /\ (changes<4 \/ to # 0)
   /\ (changes#4 \/ mode=2 \/ to=2)
  /\ (changes<5 \/ to=1) /\ (~retired \/ to # 0)
   /\ mode'=to /\ changes'=changes+1
   /\ UNCHANGED <<role,retired,attempts,exposed>>
Set(r) == /\ role'=r /\ UNCHANGED <<mode,changes,retired,attempts,exposed>>
Retire == /\ ~retired /\ retired'=TRUE /\ mode'=IF mode=2 THEN 2 ELSE 1
          /\ UNCHANGED <<changes,role,attempts,exposed>>
Admit ==
   /\ CanEnter /\ attempts<2 /\ attempts'=attempts+1
   /\ exposed'=(exposed \/ (mode=1 /\ role # "Allow" /\ changes>0))
   /\ UNCHANGED <<mode,changes,role,retired>>
CanRestore == mode=2 \/ (mode=0 /\ changes + (IF Bug="Fence" THEN 0 ELSE 1)<4)
                    \/ (mode=1 /\ changes<5)
Next == (\E to \in 0..2: Change(to)) \/ (\E r \in {"None","Allow","Deny"}: Set(r)) \/ Retire \/ Admit
Spec == Init /\ [][Next]_v
Guarded ==
    /\ ~exposed
    /\ (CanEnter => (~retired /\ role # "Deny" /\ mode # 2 /\ changes<5))
    /\ (CanRestore /\ mode=0 => changes+1<4)
    /\ (CanRestore /\ mode=1 => changes+1<6)
NeverSeed == ~(mode=1 /\ changes=0 /\ role="None" /\ attempts>0)
NeverRestricted == ~(mode=1 /\ changes=2 /\ role="None" /\ ~CanEnter /\ ~retired)
NeverAllow == ~(mode=1 /\ changes=2 /\ role="Allow" /\ CanEnter)
NeverStop == ~(mode=0 /\ changes=3 /\ ~CanRestore)
=============================================================================
