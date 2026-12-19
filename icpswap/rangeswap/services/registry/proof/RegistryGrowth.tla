--------------------------- MODULE RegistryGrowth ---------------------------
EXTENDS Naturals
CONSTANT Fault
\* A retained right plus an in-flight creation. One additional user can
\* join beyond V1's single slot. The retired withdrawal tail is inherited.
VARIABLES v, rows, free, paid, right, inflight, seen, attempts, batch, hash,
          newUser, pending, sent, replayed, snapshots
vars == <<v,rows,free,paid,right,inflight,seen,attempts,batch,hash,
          newUser,pending,sent,replayed,snapshots>>
Base == 5
Ceiling == Base + 1 + 2 * 2
History == Ceiling * 2 + 5
Try == 2
Owed == IF right \in {"ready","held"} THEN 1 ELSE 0
Init == /\ v = 1 /\ rows = 3 /\ free = 1 /\ paid = 0
        /\ right = "held" /\ inflight = TRUE /\ seen = {1,2,3} /\ attempts = 0
        /\ batch = "sent" /\ hash = 7 /\ newUser = FALSE /\ pending = FALSE /\ sent = 0
        /\ replayed = FALSE /\ snapshots = 0
Append == /\ rows' = rows + 1 /\ seen' = seen \cup {rows + 1}
Convert == /\ v = 1 /\ v' = 2
           /\ seen' = IF Fault = "replay" THEN {1,3} ELSE seen
           /\ free' = IF Fault = "credit" THEN free + 1 ELSE free
           /\ batch' = IF Fault = "batch" THEN "done" ELSE batch
           /\ hash' = IF Fault = "hash" THEN 0 ELSE hash
           /\ UNCHANGED <<rows, paid, right,inflight,attempts,newUser,pending,
                          sent,replayed,snapshots>>
Resolve == /\ v = 2 /\ inflight /\ inflight' = FALSE
           /\ right' \in {"ready","spent"}
           /\ UNCHANGED <<v,rows,free,paid,seen,attempts,batch,hash,
                          newUser,pending,sent,replayed,snapshots>>
Return == /\ v = 2 /\ right = "ready" /\ right' = "returned" /\ Append
          /\ free' = free + 1
          /\ UNCHANGED <<v,paid,inflight,attempts,batch,hash,newUser,pending,
                         sent,replayed,snapshots>>
Admit == /\ v = 2 /\ rows < (IF Fault = "slots" THEN Ceiling ELSE Base)
         /\ Append /\ newUser' = TRUE /\ snapshots' = snapshots + 1
         /\ UNCHANGED <<v,free,paid,right,inflight,attempts,batch,hash,pending,
                        sent,replayed>>
Exit == /\ v = 2 /\ free > 0 /\ attempts < Try /\ ~pending
        /\ (Owed = 0 \/ Fault = "guard")
        /\ Append /\ free' = 0 /\ sent' = free /\ pending' = TRUE /\ attempts' = attempts + 1
        /\ UNCHANGED <<v,paid,right,inflight,batch,hash,newUser,replayed,snapshots>>
Verdict == /\ pending /\ pending' = FALSE /\ sent' = 0
           /\ (\/ /\ paid' = paid + sent /\ UNCHANGED free
               \/ /\ free' = free + sent /\ UNCHANGED paid)
           /\ UNCHANGED <<v,rows,right,inflight,seen,attempts,batch,hash,newUser,
                          replayed,snapshots>>
Replay == /\ v = 2 /\ ~replayed /\ replayed' = TRUE
          /\ UNCHANGED <<v,rows,free,paid,right,inflight,seen,attempts,batch,
                         hash,newUser,pending,sent,snapshots>>
Next == Convert \/ Resolve \/ Return \/ Admit \/ Exit \/ Verdict \/ Replay \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
GrowthSafe ==
    /\ seen = 1..rows /\ batch = "sent" /\ hash = 7
    /\ free + paid + sent + Owed + (IF right = "spent" THEN 1 ELSE 0) = 2
    /\ (attempts > 0 => Owed = 0)
    /\ (newUser => rows >= 4)
    /\ rows + Owed + (Try - attempts) + Try <= Ceiling
    /\ 2 * (rows + Owed + (Try - attempts) + Try) + 5 <= History
NeverMigrated == ~(v = 2 /\ inflight /\ batch = "sent")
NeverEnlarged == ~(newUser /\ rows = Base /\ replayed)
NeverReturned == ~(right = "returned" /\ newUser /\ paid = 2)
NeverSettled == ~(right = "spent" /\ newUser /\ paid = 1)
NeverRetry == ~(attempts = 2 /\ right = "returned" /\ paid = 2)
NeverExhausted == ~(attempts = 2 /\ free = 2 /\ ~pending)
=============================================================================
