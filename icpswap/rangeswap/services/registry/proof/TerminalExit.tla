----------------------------- MODULE TerminalExit -----------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Fault
\* Two owners arrive with full ordinary IDs, one unresolved right/withdrawal
\* abstracted by Blocked. Each gets one individual slot before competing for
\* one more shared slot. A pending transfer may have paid on the ledger.
Owners == {"a", "b"}
VARIABLES mode, count, funds, ledger, cooled, issued, shared, ordinary, valid, replays
vars == <<mode,count,funds,ledger,cooled,issued,shared,ordinary,valid,replays>>
Init ==
    /\ mode = [o \in Owners |-> "blocked"]
    /\ count = [o \in Owners |-> 0]
    /\ funds = [o \in Owners |-> 1]
    /\ ledger = [o \in Owners |-> 0]
    /\ cooled = {} /\ issued = {} /\ shared = 1
    /\ ordinary = 7 /\ valid = TRUE /\ replays = FALSE
Clear(o) ==
    /\ mode[o] = "blocked" /\ mode' = [mode EXCEPT ![o]="refused"]
    /\ UNCHANGED <<count,funds,ledger,cooled,issued,shared,ordinary,valid,replays>>
Wait(o) ==
    /\ mode[o] = "refused" /\ o \notin cooled
    /\ cooled' = cooled \cup {o}
    /\ UNCHANGED <<mode,count,funds,ledger,issued,shared,ordinary,valid,replays>>
Start(o,caller,fresh) ==
    /\ mode[o] = "refused" \/ (mode[o] = "blocked" /\ Fault = "blocked")
    /\ funds[o] = 1
    /\ (caller=o \/ Fault="owner") /\ (fresh \/ Fault="terms")
    /\ (o \in cooled \/ Fault \in {"cooldown","blocked"})
    /\ (count[o] = 0 \/ shared = 1 \/ Fault="quota")
    /\ mode' = [mode EXCEPT ![o]="pending"]
    /\ count' = [count EXCEPT ![o]=@+1]
    /\ funds' = [funds EXCEPT ![o]=0]
    /\ cooled' = cooled \ {o}
    /\ issued' = issued \cup {<<o, IF Fault = "memo" THEN 1 ELSE count'[o]>>}
    /\ shared' = IF count[o] = 0 THEN shared ELSE 0
    /\ ordinary' = IF Fault="ordinary" THEN 0 ELSE ordinary
    /\ valid' = (valid /\ caller=o /\ fresh /\ mode[o]="refused" /\ o \in cooled)
    /\ UNCHANGED <<ledger,replays>>
Refused(o) ==
    /\ mode[o]="pending" \/ (mode[o]="lost" /\ Fault="unknown")
    /\ mode' = [mode EXCEPT ![o]="refused"] /\ funds' = [funds EXCEPT ![o]=1]
    /\ UNCHANGED <<count,ledger,cooled,issued,shared,ordinary,valid,replays>>
Paid(o) ==
    /\ mode[o]="pending"
    /\ mode' \in {[mode EXCEPT ![o]="lost"], [mode EXCEPT ![o]="paid"]}
    /\ ledger' = [ledger EXCEPT ![o]=@+1]
    /\ UNCHANGED <<funds,count,cooled,issued,shared,ordinary,valid,replays>>
Evidence(o) ==
    /\ mode[o]="lost" \/ (mode[o]="pending" /\ Fault="evidence")
    /\ mode' = [mode EXCEPT ![o]="paid"]
    /\ UNCHANGED <<funds,count,ledger,cooled,issued,shared,ordinary,valid,replays>>
Replay(o) ==
    /\ count[o]>0 /\ ~replays /\ replays'=TRUE
    /\ ledger' = IF Fault="retry" THEN [ledger EXCEPT ![o]=@+1] ELSE ledger
    /\ UNCHANGED <<mode,count,funds,cooled,issued,shared,ordinary,valid>>
Next == \/ \E o \in Owners :
              \/ Clear(o) \/ Wait(o) \/ Refused(o) \/ Paid(o) \/ Evidence(o) \/ Replay(o)
              \/ \E c \in Owners, fresh \in BOOLEAN : Start(o,c,fresh)
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
TerminalExitSafe ==
    /\ ordinary = 7 /\ valid
    /\ Cardinality(issued) = count["a"] + count["b"]
    /\ Cardinality(issued) + shared + Cardinality({o \in Owners : count[o]=0}) = 3
    /\ \A o \in Owners :
        /\ count[o] <= 2
        /\ funds[o] + ledger[o] + (IF mode[o]="pending" THEN 1 ELSE 0) = 1
        /\ (ledger[o]=1) = (mode[o] \in {"lost","paid"})
        /\ (funds[o]=1) = (mode[o] \in {"blocked","refused"})
NeverShared == ~(shared=0 /\ mode["a"]="paid" /\ count["b"]=0)
NeverProtected == ~(count["a"]=2 /\ mode["a"]="refused" /\ mode["b"]="paid")
NeverLost == ~(mode["a"]="lost" /\ replays)
NeverPaid == ~(mode["a"]="paid" /\ mode["b"]="paid" /\ shared=0)
NeverSpent == ~(shared=0 /\ mode["a"]="refused" /\ mode["b"]="refused" /\ Cardinality(issued)=3)
=============================================================================
