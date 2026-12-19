--------------------------- MODULE Authority ----------------------------
EXTENDS Naturals, ICRules
CONSTANT Bug
VARIABLES role, phase, seen, first, second, origins, rejected,
          balance, reserved, delivered, reused
vars == <<role,phase,seen,first,second,origins,rejected,balance,reserved,delivered,reused>>
Owners == {"Registry","Governance"}
Operations == {"SetOrigins","AddController","DropRegistry","DropGovernance"}
Init ==
   /\ role \in {"Governance","Controller","Admin","Owner"}
   /\ phase = "Before" /\ seen = {} /\ first = Owners /\ second = Owners
   /\ origins = {} /\ rejected = TRUE
   /\ balance = 1 /\ reserved = 0 /\ delivered = 0 /\ reused = FALSE
\* A failed batch has no effect, including on the first target.
Attempt ==
   /\ phase \in {"Before","After"} /\ seen # Operations
   /\ \E op \in Operations \ seen:
        /\ seen' = seen \cup {op}
        /\ rejected' = ~(Bug = "Allow" /\ role = "Governance")
        /\ first' = CASE Bug = "Partial" /\ op = "AddController" -> Owners \cup {"Other"}
                       [] Bug = "Drop" /\ op = "DropGovernance" -> {"Registry"}
                       [] OTHER -> first
        /\ second' = IF Bug = "Detach" /\ op = "DropRegistry" THEN {"Governance"} ELSE second
        /\ origins' = IF op = "SetOrigins" /\ Bug = "Delegate" THEN {"Website"} ELSE origins
   /\ UNCHANGED <<role,phase,balance,reserved,delivered,reused>>
Fence ==
   /\ phase = "Before" /\ seen = Operations /\ phase' = "Paused"
   /\ UNCHANGED <<role,seen,first,second,origins,rejected,balance,reserved,delivered,reused>>
Keep ==
   /\ phase = "Paused" /\ phase' = "After" /\ seen' = {}
   /\ balance' = IF Bug = "Erase" THEN 0 ELSE balance
   /\ UNCHANGED <<role,first,second,origins,rejected,reserved,delivered,reused>>
Withdraw ==
   /\ phase = "After" /\ seen = Operations /\ phase' = "Reserved"
   /\ balance' = 0 /\ reserved' = 1
   /\ UNCHANGED <<role,seen,first,second,origins,rejected,delivered,reused>>
Settle ==
   /\ phase = "Reserved" /\ phase' = "Paid"
   /\ reserved' = 0 /\ delivered' = 1
   /\ UNCHANGED <<role,seen,first,second,origins,rejected,balance,reused>>
Replay ==
   /\ phase = "Paid" /\ ~reused /\ reused' = TRUE
   /\ delivered' = IF Bug = "Replay" THEN 2 ELSE delivered
   /\ UNCHANGED <<role,phase,seen,first,second,origins,rejected,balance,reserved>>
Next == Attempt \/ Fence \/ Keep \/ Withdraw \/ Settle \/ Replay \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeAuthority ==
   /\ first = Owners /\ second = Owners /\ rejected /\ origins = {}
   /\ balance + reserved + delivered = 1
   /\ (phase = "Paid" => delivered = 1)
NeverAdmin == ~(role = "Admin" /\ phase = "Before" /\ seen = Operations)
NeverGovernor == ~(role = "Governance" /\ phase = "After" /\ seen = Operations)
NeverController == ~(role = "Controller" /\ phase = "After" /\ seen = Operations)
NeverOwner == ~(role = "Owner" /\ phase = "After" /\ seen = Operations)
NeverPaused == ~(phase = "Paused")
NeverReserved == ~(phase = "Reserved" /\ reserved = 1)
NeverPaid == ~(phase = "Paid" /\ delivered = 1)
NeverReplay == ~(phase = "Paid" /\ delivered = 1 /\ reused)
=========================================================================
