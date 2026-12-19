--------------------------- MODULE Treasury ----------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES physical, cash, rights, earned, quote, seq, stage, attempts
vars == <<physical, cash, rights, earned, quote, seq, stage, attempts>>
Init ==
    /\ physical = 5 /\ cash = 1 /\ rights = 2 /\ earned = 2
    /\ quote = 0 /\ seq = 0 /\ stage = "Idle" /\ attempts = 0
Observe ==
    /\ stage = "Idle" /\ stage' = "Quoted" /\ quote' = physical
    /\ UNCHANGED <<physical, cash, rights, earned, seq, attempts>>
Return ==
    /\ rights = 2 /\ rights' = 0 /\ cash' = cash + 2
    /\ seq' = seq + 1
    /\ UNCHANGED <<physical, earned, quote, stage, attempts>>
WalletExit ==
    /\ cash > 0 /\ physical >= cash /\ cash' = 0
    /\ seq' = seq + 1 /\ physical' = physical - cash
    /\ UNCHANGED <<rights, earned, quote, stage, attempts>>
Send ==
    /\ stage = "Quoted" /\ seq = 0
    /\ \E gross \in {2,3} :
          /\ (Fault = "omitRights" \/ gross <= earned)
          /\ quote >= cash + (IF Fault = "omitRights" THEN 0 ELSE rights) + gross
          /\ physical' = physical - gross
          /\ earned' = IF earned >= gross THEN earned - gross ELSE 0
    /\ stage' = "Held" /\ attempts' = attempts + 1
    /\ UNCHANGED <<quote, cash, rights, seq>>
Recover ==
    /\ stage = "Held" /\ stage' = "Confirmed"
    /\ UNCHANGED <<quote, physical, cash, rights, earned, seq, attempts>>
Resend ==
    /\ Fault = "retry" /\ stage = "Held" /\ attempts = 1
    /\ attempts' = attempts + 1 /\ UNCHANGED <<physical, cash, rights, earned, quote, seq, stage>>
Next == Observe \/ Return \/ WalletExit \/ Send \/ Recover \/ Resend \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Backed == physical >= cash + rights /\ attempts <= 1
NeverReturned == ~(stage = "Confirmed" /\ cash = 3)
NeverStale == ~(stage = "Quoted" /\ seq > 0)
NeverUnknown == ~(stage = "Held" /\ cash = 0 /\ rights = 0)
===========================================================================
