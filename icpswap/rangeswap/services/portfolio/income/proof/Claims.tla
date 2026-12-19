--------------------------- MODULE Claims ---------------------------
EXTENDS Integers, Sequences
L == INSTANCE ICRCLedger
IC == INSTANCE ICRules
CONSTANT Bug
VARIABLES fee, earned, slot, ledger, credit, reserved, stopped
vars == <<fee,earned,slot,ledger,credit,reserved,stopped>>
Pool == L!Account("Pool",L!None)
Wallet == L!Account("LP",L!None)
Cash(a) == ledger.balances[L!Key(a)]
Gross == earned[1]+earned[2]
\* One of the two assets. Principal is never a claim.
Leg(n) ==
    LET x == IF Bug="Principal" THEN n+7 ELSE n
        send == IF Bug="Equal" THEN x >= fee ELSE x > fee
    IN [net |-> IF send THEN x-fee ELSE 0,
        cost |-> IF send THEN fee ELSE 0,
        dust |-> IF send THEN 0 ELSE x]
Sum(k) == IF Bug="Pool" THEN Leg(Gross)[k]
          ELSE Leg(earned[1])[k]+Leg(earned[2])[k]
Init ==
    /\ fee \in {0,2,3} /\ earned \in [1..2 -> {0,1,2,3,4,8}]
    /\ ledger = L!Start([k \in {L!Key(Pool),L!Key(Wallet)} |->
          IF k=L!Key(Pool) THEN Gross ELSE 0])
    /\ slot=1 /\ credit=0 /\ reserved=0 /\ stopped=FALSE
Claim ==
    /\ slot <= 2 /\ ~stopped
    /\ LET x == earned[slot]
       IN IF x <= fee THEN
             /\ credit'=credit+x /\ slot'=slot+1
             /\ UNCHANGED <<ledger,reserved,stopped>>
          ELSE
             \E ok \in BOOLEAN, liveFee \in {fee,fee+1} :
               LET arg == L!Transfer(L!None,Wallet,x-fee,fee,slot,0)
                   res == L!Apply(ledger,L!Policy(liveFee,1,0,TRUE),0,Pool.owner,arg)
                   sent == IC!Dispatched(TRUE,0,ok,TRUE)
               IN /\ stopped'= (~sent \/ res.status # "Ok")
                  /\ ledger'=IF sent THEN res.state ELSE ledger
                  /\ reserved'=IF stopped' THEN x ELSE 0
                  /\ slot'=slot+1 /\ UNCHANGED credit
    /\ UNCHANGED <<fee,earned>>
Next == Claim \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
ClaimPreview ==
    /\ (slot>1 => Sum("net")+Sum("dust")+Sum("cost")=Gross)
    /\ Cash(Wallet)+Cash(Pool)+Len(ledger.history)*fee=Gross
    /\ Cash(Pool)>=credit+reserved
    /\ (stopped => reserved>fee /\ Cash(Wallet)<Sum("net"))
    /\ (slot=3 /\ ~stopped => Cash(Wallet)=Sum("net")
        /\ credit=Sum("dust") /\ Len(ledger.history)*fee=Sum("cost"))
NeverDust == ~(slot=3 /\ ~stopped /\ credit>fee /\ Cash(Wallet)=0)
NeverBoth == ~(slot=3 /\ ~stopped /\ Cash(Wallet)>0 /\ credit=fee /\ fee>0)
NeverFree == ~(slot=3 /\ ~stopped /\ fee=0 /\ Len(ledger.history)=2)
NeverHeld == ~(stopped /\ Cash(Wallet)>0 /\ reserved>fee)
=====================================================================
