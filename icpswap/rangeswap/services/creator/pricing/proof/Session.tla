------------------------------ MODULE Session ------------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES pc, current, key, sent, stale, invalidatedAt
vars == <<pc,current,key,sent,stale,invalidatedAt>>
Init == /\ pc = "preview" /\ current = TRUE /\ key \in {"free","foreign"}
        /\ sent = FALSE /\ stale = FALSE /\ invalidatedAt = "none"
Invalidate == /\ current /\ pc # "done"
              /\ current' = FALSE /\ invalidatedAt' = pc
              /\ UNCHANGED <<pc,key,sent,stale>>
Review == /\ pc = "preview" /\ pc' = "publish"
          /\ UNCHANGED <<current,key,sent,stale,invalidatedAt>>
Publish ==
    LET ready == current \/ Fault = "publish"
    IN /\ pc = "publish" /\ pc' = IF ready THEN "approved" ELSE "done"
       /\ stale' = (ready /\ ~current)
       /\ UNCHANGED <<current,key,sent,invalidatedAt>>
Reserve ==
    LET write == current /\ key = "free"
    IN /\ pc = "approved"
       /\ key' = IF write THEN "ours" ELSE key
       /\ pc' = IF write THEN "stored" ELSE "done"
       /\ UNCHANGED <<current,sent,stale,invalidatedAt>>
ReadAgain ==
    /\ pc = "stored" /\ pc' = "dispatch"
    /\ UNCHANGED <<current,key,sent,stale,invalidatedAt>>
Dispatch ==
    LET send == current \/ Fault = "submit"
    IN /\ pc = "dispatch" /\ pc' = "reply"
       /\ sent' = send /\ stale' = (stale \/ (send /\ ~current))
       /\ UNCHANGED <<current,key,invalidatedAt>>
UnknownOrStopped ==
    /\ pc = "reply" /\ pc' = "done"
    /\ key' = IF (~sent /\ Fault # "orphan") \/ (~current /\ Fault = "drop")
              THEN "free" ELSE key
    /\ UNCHANGED <<current,sent,stale,invalidatedAt>>
DefiniteRefusal ==
    /\ pc = "reply" /\ sent /\ pc' = "rejected"
    /\ key' = IF Fault = "refusal" /\ ~current THEN key ELSE "free"
    /\ UNCHANGED <<current,sent,stale,invalidatedAt>>
Next == DefiniteRefusal \/ Invalidate \/ Review \/ Publish \/ Reserve \/ ReadAgain \/ Dispatch
     \/ UnknownOrStopped \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafePrompt == /\ ~stale /\ (sent /\ pc # "rejected" => key = "ours")
              /\ (pc = "done" /\ ~sent => key # "ours")
              /\ (pc = "rejected" => key = "free")
NeverRefusal == ~(invalidatedAt = "reply" /\ pc = "rejected")
NeverStaleReview == ~(invalidatedAt = "publish" /\ pc = "done")
NeverLateCancel == ~(invalidatedAt = "dispatch" /\ pc = "done" /\ key = "free")
NeverRetained == ~(invalidatedAt = "reply" /\ sent /\ pc = "done")
NeverForeign == ~(key = "foreign" /\ pc = "done")
=============================================================================
