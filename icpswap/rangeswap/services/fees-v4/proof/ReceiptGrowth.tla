---------------------------- MODULE ReceiptGrowth -----------------------------
EXTENDS Naturals
CONSTANT Bug
VARIABLES before, watched, installed, floor, total, slot
vars == <<before,watched,installed,floor,total,slot>>

\* Follow one identifier as the desk moves from 128 physical slots to 512.
\* A zero marker stands for any contents other than this particular receipt.
Trim(n,k) == IF n > k THEN n-k ELSE 0
Prior == Trim(before,128)
Old == watched > Prior /\ watched <= before
Index == (watched-1) % 512
Init ==
    /\ before \in {0,128,129,512,643}
    /\ watched \in {1,Prior,Prior+1,before,before+1,before+385}
    /\ watched > 0
    /\ installed = FALSE /\ floor = 0 /\ total = before /\ slot = 0
Keep ==
    /\ ~installed /\ installed' = TRUE
    /\ floor' = IF Bug = "Floor" THEN 0 ELSE Prior
    /\ slot' = IF Old /\ ~(Bug = "First" /\ watched = Prior+1)
                  /\ ~(Bug = "Index" /\ Index # (watched-1) % 128)
               THEN watched ELSE 0
    /\ UNCHANGED <<before,watched,total>>
Write ==
    /\ installed /\ total < before+513
    /\ slot' = IF total % 512 = Index
               THEN IF total+1 = watched THEN watched ELSE 0
               ELSE slot
    /\ total' = total+1
    /\ UNCHANGED <<before,watched,installed,floor>>
Next == Keep \/ Write \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

Age == Trim(total,IF Bug = "Early" THEN 128 ELSE 512)
Exclusive == IF floor > Age THEN floor ELSE Age
Visible == watched > Exclusive /\ watched <= total
CanRetry == watched > (IF Bug = "Retry" THEN Age ELSE Exclusive) /\ watched <= total
Expected == watched > Prior /\ watched <= total /\ watched+512 > total
ReceiptWindow ==
    installed =>
        /\ floor = Prior /\ Exclusive <= total
        /\ Visible = Expected /\ CanRetry = Expected
        /\ (slot = watched) = Expected
NeverOldest == ~(installed /\ before = 643 /\ watched = 516 /\ slot = 516)
NeverHole == ~(installed /\ before = 129 /\ watched = 1 /\ ~Visible /\ ~CanRetry)
NeverCycle == ~(installed /\ before = 512 /\ total = 897 /\ watched = 513 /\ slot = 513)
NeverEviction == ~(installed /\ before = 512 /\ total = 1025 /\ watched = 513 /\ slot = 0)
=============================================================================
