----------------------------- MODULE GrantOrder -----------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES path, day, old, young, refused
vars == <<path, day, old, young, refused>>
\* A charge on day 6 falls out on day 13, exactly when the older grant
\* expires. One unit is 5% of opening. Both grants fit on a fresh book.
Init ==
    /\ path \in {"Overlap","Free","Other","Stale","Protected","Open","Tie","Cash","Receipts"}
    /\ day = 12 /\ old = 0 /\ young = 0 /\ refused = FALSE
Earlier == path \in {"Overlap","Free","Tie","Cash","Receipts"} /\ old = 0 /\ day < 13
Scarce == path \in {"Overlap","Tie","Cash","Receipts"}
Prior == IF day < 13 /\ path \notin {"Free","Cash","Receipts"} THEN 1 ELSE 0
\* The first candidate has to fit even without another mandate.
Fits == Prior + old < 2 /\ (path \notin {"Cash","Receipts"} \/ old = 0)
Ahead ==
    \/ /\ Earlier /\ Scarce /\ Fault # "Race"
       /\ (path # "Tie" \/ Fault # "Tie")
       /\ (path # "Cash" \/ Fault # "Cash")
       /\ (path # "Receipts" \/ Fault # "Receipts")
    \/ /\ day = 12 /\ path \in {"Other","Open","Protected","Stale","Free"} /\ Fault = path
Young ==
    /\ young = 0 /\ Fits /\ ~refused
    /\ young' = (IF Ahead THEN 0 ELSE day) /\ refused' = Ahead
    /\ UNCHANGED <<old,day,path>>
Old ==
    /\ Earlier /\ (young = 0 \/ ~Scarce)
    /\ old' = 1 /\ UNCHANGED <<day,path,young,refused>>
Advance ==
    /\ day = 12 /\ day' = 13 /\ refused' = FALSE
    /\ UNCHANGED <<old,young,path>>
Next == Young \/ Old \/ Advance \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
GrantOrderSafe ==
    /\ (young = 12 /\ Scarce => old = 1)
    /\ (refused => Scarce)
    /\ (path = "Overlap" => Prior + old + (IF young > 0 THEN 1 ELSE 0) <= 2)
NeverBoth == ~(path = "Overlap" /\ old = 1 /\ young = 13)
NeverTurn == ~(path = "Overlap" /\ refused /\ old = 1)
NeverFree == ~(path = "Free" /\ young = 12 /\ old = 0)
NeverOther == ~(path = "Other" /\ young = 12)
NeverOpen == ~(path = "Open" /\ young = 12)
NeverProtected == ~(path = "Protected" /\ young = 12)
NeverStale == ~(path = "Stale" /\ young = 12)
NeverTie == ~(path = "Tie" /\ refused)
NeverCash == ~(path = "Cash" /\ refused)
NeverReceipts == ~(path = "Receipts" /\ refused)
=============================================================================
