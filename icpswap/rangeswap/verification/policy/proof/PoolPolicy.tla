--------------------------- MODULE PoolPolicy ---------------------------
EXTENDS Naturals
CONSTANT IgnoreRetirement
VARIABLES registry, creation, stage, epoch, pending, last, funding, exit, refused
v == <<registry, creation, stage, epoch, pending, last, funding, exit, refused>>
Init == /\ registry = 0 /\ creation = 0 /\ stage = "Empty" /\ epoch = 0
        /\ pending = 0 /\ last = 0 /\ funding = "None" /\ exit = FALSE /\ refused = FALSE
Pin == /\ registry = 0 /\ registry' = 1
       /\ UNCHANGED <<creation, stage, epoch, pending, last, funding, exit, refused>>
Activate(who) ==
     /\ registry = 1 /\ stage = "Empty"
     /\ (IF who = registry
        THEN /\ stage' = "Withdraw" /\ creation' = 42 /\ epoch' = 1 /\ UNCHANGED refused
        ELSE /\ refused' = TRUE /\ UNCHANGED <<stage, creation, epoch>>)
     /\ UNCHANGED <<registry, pending, last, funding, exit>>
Manage(to) ==
    /\ stage \in {"Withdraw","Normal","Paused","Retired"}
    /\ to # stage /\ epoch < 6
    /\ (stage # "Retired" \/ (IgnoreRetirement /\ to = "Normal"))
    /\ stage' = to /\ epoch' = epoch + 1
    /\ last' = (IF to = "Retired" THEN epoch + 1 ELSE last)
    /\ UNCHANGED <<registry, creation, pending, funding, exit, refused>>
Prepare == /\ stage = "Normal" /\ funding = "None" /\ pending' = epoch
           /\ funding' = "Ready"
           /\ UNCHANGED <<registry, creation, stage, epoch, last, exit, refused>>
Issue == /\ funding = "Ready" /\ pending = epoch /\ stage = "Normal"
         /\ funding' = "Sent"
         /\ UNCHANGED <<registry, creation, stage, epoch, pending, last, exit, refused>>
Confirm == /\ funding = "Sent"
           /\ funding' = (IF stage = "Normal" THEN "Filled" ELSE "Reserved")
           /\ UNCHANGED <<registry, creation, stage, epoch, pending, last, exit, refused>>
Drain == /\ funding = "Reserved" /\ stage \in {"Withdraw","Normal","Retired"}
         /\ exit' = TRUE
         /\ UNCHANGED <<registry, creation, stage, epoch, pending, last, funding, refused>>
Next == Pin \/ (\E w \in {1,2}: Activate(w)) \/ Prepare \/ Issue \/ Confirm \/ Drain
        \/ (\E s \in {"Normal","Paused","Withdraw","Retired"}: Manage(s))
        \/ ((stage = "Retired" \/ epoch = 6) /\ UNCHANGED v)
Spec == Init /\ [][Next]_v
SafeRetirement == /\ (last > 0 => stage = "Retired")
                  /\ (stage # "Empty" => registry = 1 /\ creation = 42)
                  /\ (exit => funding = "Reserved")
NeverRefused == ~refused
NeverFilled == funding # "Filled"
NeverReserved == ~(stage = "Retired" /\ funding = "Reserved")
NeverDrained == ~(stage = "Retired" /\ exit)
=============================================================================
