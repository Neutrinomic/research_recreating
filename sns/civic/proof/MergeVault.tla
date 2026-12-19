------------------------------- MODULE MergeVault -------------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES old, id, revision, request, phase, booked, minted, stake, free, paid,
          delayed, excess, busy, tag, lock, earned, bias, reserve, snap, unlock
vars == <<old,id,revision,request,phase,booked,minted,stake,free,paid,
          delayed,excess,busy,tag,lock,earned,bias,reserve,snap,unlock>>
\* A retained, reward-enabled V4 owner with one delayed payout of 3,
\* free maturity of 6 and an optional existing dissolved stake.
\* A tag outside all legal seat numbers separates the two mint purposes.
Tag == 16
Init ==
    /\ old \in {0, 10} /\ stake = old /\ id \in {1,2} /\ free = 6 /\ delayed = 3
    /\ revision = 2 /\ request = 0 /\ phase = "Old" /\ paid = 0
    /\ booked = 0 /\ minted = 0 /\ excess = 0 /\ tag = 0 /\ lock = FALSE
    /\ busy \in {"Free","Read","Payout"} /\ earned = 0 /\ bias = 0
    /\ snap = old /\ reserve = 0 /\ unlock = (old > 0)
Keep ==
    /\ phase = "Old" /\ phase' = "Ready"
    /\ delayed' = IF Fault = "Drop" THEN 0 ELSE delayed
    /\ UNCHANGED <<old,id,revision,request,booked,minted,stake,free,paid,
                    excess,busy,tag,lock,earned,bias,reserve,snap,unlock>>
Clear ==
    /\ phase = "Ready" /\ busy # "Free" /\ busy' = "Free"
    /\ UNCHANGED <<old,id,revision,request,phase,booked,minted,stake,free,
                    paid,delayed,excess,tag,lock,earned,bias,reserve,snap,unlock>>
Admit ==
    /\ phase = "Ready" /\ (busy = "Free" \/ Fault = "Busy")
    /\ phase' = "Held" /\ revision' = revision + 1 /\ request' = revision + 1
    /\ tag' = IF Fault = "QueueKey" THEN id ELSE id + Tag
    /\ free' = free - 4 /\ booked' = 4 /\ lock' = TRUE
    /\ reserve' = IF Fault = "Reserve" THEN 0 ELSE 1
    /\ UNCHANGED <<old,id,minted,stake,paid,delayed,excess,busy,earned,bias,snap,unlock>>
Disburse ==
    /\ phase # "Old" /\ delayed = 3
    /\ paid' = 3 /\ delayed' = 0
    /\ booked' = IF Fault = "QueueHold" THEN 0 ELSE booked
    /\ UNCHANGED <<old,id,revision,request,phase,minted,stake,free,excess,busy,tag,lock,earned,bias,reserve,snap,unlock>>
Award ==
    /\ phase \in {"Held","Receipt"} /\ earned = 0 /\ earned' = 1
    /\ free' = free + 1 /\ revision' = revision + 1
    /\ UNCHANGED <<old,id,request,phase,booked,minted,stake,paid,delayed,excess,busy,tag,lock,bias,reserve,snap,unlock>>
Mint ==
    /\ phase = "Held" /\ phase' = "Receipt" /\ minted' = booked
    /\ lock' = (Fault # "Early")
    /\ UNCHANGED <<old,id,revision,request,booked,stake,free,paid,delayed,excess,busy,tag,earned,bias,reserve,snap,unlock>>
Race ==
    /\ phase = "Receipt" /\ bias = 0 /\ excess = 0
    /\ (~lock \/ Fault \in {"Sweep","Claim","Topup"})
    /\ IF Fault = "Sweep" /\ old = 0
       THEN /\ excess' = minted /\ UNCHANGED bias
       ELSE /\ (IF Fault = "Claim" THEN old = 0 ELSE old > 0)
            /\ bias' = minted /\ UNCHANGED excess
    /\ UNCHANGED <<old,id,revision,request,phase,booked,minted,stake,free,paid,delayed,busy,tag,lock,earned,reserve,snap,unlock>>
Finish ==
    /\ phase \in {"Held","Receipt"}
    /\ phase' = IF phase = "Held" THEN "Declined" ELSE "Merged"
    /\ lock' = FALSE /\ stake' = stake + minted /\ booked' = 0
    /\ unlock' = (unlock \/ (minted > 0 /\ Fault # "Exit"))
    /\ snap' = IF Fault = "Snap" THEN stake' ELSE snap
    /\ reserve' = 0 /\ free' = free + (booked - minted)
    /\ revision' = IF Fault = "Rewind" THEN request ELSE revision + 1
    /\ UNCHANGED <<old,id,request,minted,paid,delayed,excess,busy,tag,earned,bias>>
Next == Keep \/ Clear \/ Admit \/ Disburse \/ Award \/ Mint \/ Race \/ Finish \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Ongoing == phase \in {"Held","Receipt"}
MergeVaultSafe ==
    /\ paid + delayed = 3 /\ stake + free + booked = old + 6 + earned
    /\ (request > 0 => busy = "Free" /\ tag = id + Tag)
    /\ lock = Ongoing /\ reserve = (IF Ongoing THEN 1 ELSE 0)
    /\ excess = 0 /\ bias = 0 /\ snap = old
    /\ (stake > 0 => unlock)
    /\ (phase \in {"Merged","Declined"} => revision = 4 + earned)
NeverBoth == ~(phase = "Merged" /\ paid = 3 /\ earned = 1)
NeverOld == ~(phase = "Merged" /\ delayed = 3 /\ id = 1)
NeverChild == ~(phase = "Merged" /\ old = 0 /\ id = 2 /\ unlock)
NeverNo == ~(phase = "Declined" /\ free = 7 /\ paid = 3)
NeverInFlight == ~(phase = "Receipt" /\ paid = 3 /\ old = 0)
================================================================================
