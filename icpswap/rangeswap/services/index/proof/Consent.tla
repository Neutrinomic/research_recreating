----------------------------- MODULE Consent -----------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT Bug
VARIABLES request, answer, book
vars == <<request,answer,book>>
\* Account one sees this pool. Account two has hidden it.
\* Method 1 pins, 2 hides, 3 checks removal, 4 is outside this service.
Empty == [caller |-> 0, method |-> 0, known |-> FALSE, exact |-> FALSE]
Declined == [caller |-> 0, method |-> 0, pool |-> 0]
Initial(busy) == [shown |-> {1}, cooling |-> busy, sent |-> 0]
Init ==
    /\ request=Empty /\ answer=Declined
    /\ book \in {Initial(TRUE),Initial(FALSE)}
MayPreview(q,busy) ==
    /\ q.known /\ q.exact
    /\ (q.method \in {1,2} \/ (q.method=3 /\ q.caller=1 /\ ~busy))
Preview ==
    /\ request=Empty
    /\ \E q \in [caller:0..2, method:1..4, known:BOOLEAN, exact:BOOLEAN] :
        LET account == IF Bug=2 THEN 1 ELSE q.caller
            remove == q.method=3
            admitted == q.known /\ q.exact /\ q.method#4 /\
                        (~remove \/ (account \in book.shown /\ ~book.cooling))
            rendered == [caller |-> account, method |-> q.method, pool |-> 1]
            touched == [book EXCEPT !.cooling=TRUE, !.sent=1]
        IN /\ request'=q
           /\ answer'=IF admitted THEN rendered ELSE Declined
           /\ book'=IC!Commit(book,touched,Bug=1 /\ admitted /\ remove,TRUE)
Next == Preview \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Consent ==
    /\ book.sent=0 /\ book.shown={1}
    /\ answer=IF MayPreview(request,book.cooling)
              THEN [caller |-> request.caller,method |-> request.method,pool |-> 1]
              ELSE Declined
NeverPin == answer.method#1
NeverHide == answer.method#2
NeverUnsigned == ~(answer.method=2 /\ answer.caller=0)
NeverRemoval == answer.method#3
NeverHidden == ~(request.method=3 /\ request.caller=2 /\ request.known /\ request.exact /\ answer=Declined)
NeverCooldown == ~(request.method=3 /\ request.caller=1 /\ request.known /\ request.exact /\ book.cooling /\ answer=Declined)
NeverMalformed == ~(request.method=1 /\ request.known /\ ~request.exact /\ answer=Declined)
NeverUnknown == ~(request.method=2 /\ ~request.known /\ request.exact /\ answer=Declined)
==========================================================================
