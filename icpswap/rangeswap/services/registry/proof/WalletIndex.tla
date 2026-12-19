--------------------------- MODULE WalletIndex ---------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES caller, ledger, indexed, observed, revision, pin, displayed
vars == <<caller,ledger,indexed,observed,revision,pin,displayed>>
Owners == {"alice","bob"}
State == {"none","funding","ready","held","returned"}
Visible(s) == <<s = "funding",s \in {"ready","held"}>>
Init ==
    /\ caller \in Owners
    /\ ledger \in [Owners -> State]
    /\ indexed = ledger /\ revision = 1 /\ pin = 0
    /\ observed = <<FALSE,FALSE>> /\ displayed = FALSE
Read ==
    LET selected == IF Fault = "owner" THEN "alice" ELSE caller IN
    /\ observed' = Visible(indexed[selected])
    /\ pin'=revision /\ displayed'=TRUE
    /\ UNCHANGED <<caller,ledger,indexed,revision>>
Change == \E owner \in Owners, value \in State:
    /\ revision < 3 /\ ledger[owner] # value
    /\ ledger' = [ledger EXCEPT ![owner] = value]
    /\ indexed' = IF Fault = "stale" THEN indexed ELSE ledger'
    /\ revision'=revision+1 /\ displayed'=IF Fault="pin" THEN displayed ELSE FALSE
    /\ UNCHANGED <<caller,observed,pin>>
Next == Read \/ Change
Spec == Init /\ [][Next]_vars
IndexedReview ==
    /\ ledger = indexed
    /\ (displayed => (pin=revision /\ observed=Visible(ledger[caller])))
NeverOtherOwner == ~(displayed /\ caller="bob" /\ ledger["alice"]="held" /\ ledger["bob"]="none")
NeverInvalidated == ~(revision>pin /\ pin>0 /\ ~displayed)
NeverRefreshed == ~(revision=3 /\ displayed /\ ledger[caller]="returned")
=========================================================================
