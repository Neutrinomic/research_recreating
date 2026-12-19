------------------------------ MODULE OperatorReads ------------------------------
EXTENDS Naturals, Sequences
CONSTANT Bug
VARIABLES history, ring, first, current, role, before, limit, reply
vars == <<history,ring,first,current,role,before,limit,reply>>
Init ==
    /\ history = <<>> /\ ring = <<>>
    /\ first = 0 /\ current = 0
    /\ role = "Idle" /\ before = 0 /\ limit = 0 /\ reply = <<>>
Public(e) == [seq |-> e.seq, kind |-> e.kind]
Record ==
    /\ role = "Idle" /\ Len(history) < 4
    /\ \E k \in {"Bind","Done","Refused"} :
        LET e == [seq |-> Len(history)+1, kind |-> k, private |-> Len(history)+10]
            prior == IF Len(ring) < 2 THEN ring ELSE Tail(ring)
        IN /\ history' = Append(history,e)
           /\ ring' = Append(prior,Public(e))
           /\ current' = IF k = "Bind" THEN e.seq ELSE current
           /\ first' = IF first = 0 THEN current' ELSE first
    /\ UNCHANGED <<role,before,limit,reply>>
Page(log,b,l) ==
    LET rows == SelectSeq(log,LAMBDA r: b = 0 \/ r.seq < b)
        count == IF l < 2 THEN l ELSE 2
    IN IF Len(rows) <= count THEN rows ELSE SubSeq(rows,Len(rows)-count+1,Len(rows))
Read ==
    /\ role = "Idle"
    /\ role' \in {"Controller","Guest","Anonymous"}
    /\ before' \in 0..5 /\ limit' \in {0,1,2,3}
    /\ reply' = IF role' = "Controller" \/ Bug THEN Page(ring,before',limit') ELSE <<>>
    /\ UNCHANGED <<history,ring,first,current>>
Next == Record \/ Read \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Visible == IF Len(history) <= 2 THEN history ELSE SubSeq(history,Len(history)-1,Len(history))
Bindings == SelectSeq(history,LAMBDA e: e.kind = "Bind")
SafeOperatorRead ==
    /\ first = (IF Len(Bindings) = 0 THEN 0 ELSE Head(Bindings).seq)
    /\ ring = [i \in 1..Len(Visible) |-> Public(Visible[i])]
    /\ (role # "Controller" => reply = <<>>)
    /\ (role = "Controller" => reply = Page(ring,before,limit))
    /\ \A i \in DOMAIN reply : DOMAIN reply[i] = {"seq","kind"}
NeverWrap == ~(role = "Controller" /\ Len(history) = 4 /\ Len(reply) = 2)
NeverDenied == ~(role = "Guest" /\ Len(ring) = 2 /\ limit = 2 /\ before = 0)
NeverRebind == ~(first > 0 /\ first # current /\ role = "Controller")
NeverCursor == ~(before = 4 /\ Len(history) = 4 /\ Len(reply) = 1)
=============================================================================
