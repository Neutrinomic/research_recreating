----------------------------- MODULE Creation -----------------------------
EXTENDS Naturals, Sequences, ICRules
CONSTANT ReopenOnTimeout

\* J15/J16: two authenticated creators each prepaid for the same sorted key.
\* One attempt each, so creator also identifies its durable generation.
\* A publication log detects a replacement even if the registry has one slot.
Creators == {"Alice", "Bob"}
VARIABLES book, installer, doubt
vars == <<book, installer, doubt>>
Init ==
    /\ book = [code |-> [c \in Creators |-> "Ready"], published |-> <<>>,
               credit |-> [c \in Creators |-> 0]]
    /\ installer = [c \in Creators |-> "Idle"]
    /\ doubt = [c \in Creators |-> "None"]

\* The reservation and send commit in one turn. Duplicate submissions,
\* retries while busy and lookups of an existing pool are read-only.
BeginInstall(c) ==
    /\ book.code[c] = "Ready" /\ installer[c] = "Idle"
    /\ Len(book.published) = 0
    /\ \A other \in Creators :
        book.code[other] # "Held" \/
            (ReopenOnTimeout /\ doubt[other] = "Timeout")
    /\ \E ok \in BOOLEAN :
        /\ book' = Commit(book, [book EXCEPT !.code[c] = "Held"], ok, TRUE)
        /\ installer' = IF Dispatched(TRUE, 0, ok, TRUE)
                        THEN [installer EXCEPT ![c] = "Pending"] ELSE installer
    /\ UNCHANGED doubt

\* The installer commits an immutable result even when the caller has
\* already timed out. A receipt refers to this key and generation only.
Install(c) ==
    /\ installer[c] = "Pending"
    /\ \E result \in {"Installed", "Refused"} :
        installer' = [installer EXCEPT ![c] = result]
    /\ UNCHANGED <<book, doubt>>

Timeout(c) ==
    /\ book.code[c] = "Held" /\ installer[c] = "Pending"
    /\ doubt[c] = "None"
    /\ doubt' = [doubt EXCEPT ![c] = "Timeout"]
    /\ UNCHANGED <<book, installer>>

Final(c) ==
    IF installer[c] = "Installed"
    THEN [book EXCEPT !.code[c] = "Spent", !.published = Append(@, c)]
    ELSE [book EXCEPT !.code[c] = "Ready"]

Keep(old) == old
Response(c) ==
    /\ book.code[c] = "Held" /\ doubt[c] = "None"
    /\ installer[c] \in {"Installed", "Refused"}
    /\ \E result \in {"Reply", "Lost", "Trap"} :
        /\ book' = HandleResponse(book, Final(c), Keep,
                                  result # "Lost", result = "Reply", TRUE)
        /\ doubt' = IF result = "Reply" THEN doubt
                    ELSE [doubt EXCEPT ![c] = result]
    /\ UNCHANGED installer

\* Recovery reads final evidence. Retain the cause for the trace.
Recover(c) ==
    /\ book.code[c] = "Held" /\ doubt[c] # "None"
    /\ installer[c] \in {"Installed", "Refused"}
    /\ book' = Final(c)
    /\ UNCHANGED <<installer, doubt>>

\* One unit denotes a restored manager-wallet credit. Its separate
\* withdrawal to the user's ledger is outside this model.
ReturnCode(c) ==
    /\ book.code[c] = "Ready"
    /\ book' = [book EXCEPT !.code[c] = "Returned", !.credit[c] = @ + 1]
    /\ UNCHANGED <<installer, doubt>>

Next == ( \E c \in Creators :
            BeginInstall(c) \/ Install(c) \/ Timeout(c) \/ Response(c)
            \/ Recover(c) \/ ReturnCode(c) ) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

SafeCreation ==
    /\ Len(book.published) <= 1
    /\ \A c \in Creators :
        /\ (book.code[c] = "Spent") <=> (book.published = <<c>>)
        /\ book.credit[c] = (IF book.code[c] = "Returned" THEN 1 ELSE 0)
        /\ (book.code[c] = "Spent" => installer[c] = "Installed")
        /\ (installer[c] = "Pending" => book.code[c] = "Held")
        /\ (installer[c] = "Installed" => book.code[c] \in {"Held", "Spent"})

NeverLatePublication == ~(doubt["Alice"] = "Timeout" /\ book.published = <<"Alice">>)
NeverRecoveredTrap == ~(doubt["Bob"] = "Trap" /\ book.published = <<"Bob">>)
NeverRefusalThenSuccess ==
    ~(installer["Alice"] = "Refused" /\ book.code["Alice"] = "Ready"
      /\ book.published = <<"Bob">>)
NeverUnusedRefund ==
    ~(doubt["Alice"] = "Lost" /\ book.published = <<"Alice">>
      /\ book.credit["Bob"] = 1)
=============================================================================
