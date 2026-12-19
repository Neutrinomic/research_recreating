------------------------------ MODULE Bulk ------------------------------
EXTENDS Naturals
CONSTANT Fault
Sources == {"A","B"}
VARIABLES phase, revision, pin, trusted, clear, grant, staged, hidden,
          audit, preserved, interrupted
vars == <<phase, revision, pin, trusted, clear, grant, staged, hidden,
          audit, preserved, interrupted>>
Init ==
    /\ phase = "Review" /\ revision = 0 /\ pin = 0
    /\ trusted = Sources /\ clear = Sources /\ grant = TRUE
    /\ staged = {} /\ hidden = {} /\ audit = {}
    /\ preserved = Sources /\ interrupted = FALSE
Plan ==
    /\ phase = "Review"
    /\ phase' = "Staging" /\ pin' = revision
    /\ UNCHANGED <<revision,trusted,clear,grant,staged,hidden,audit,preserved,interrupted>>
Stage ==
    /\ phase = "Staging"
    /\ \E pool \in Sources \ staged : staged' = staged \cup {pool}
    /\ UNCHANGED <<phase,revision,pin,trusted,clear,grant,hidden,audit,preserved,interrupted>>
Invalidate ==
    /\ phase = "Staging"
    /\ \/ /\ revision = 0 /\ revision' = 1 /\ UNCHANGED <<trusted,clear,grant>>
       \/ /\ grant /\ grant' = FALSE /\ UNCHANGED <<revision,trusted,clear>>
       \/ /\ \E pool \in trusted : trusted' = trusted \ {pool}
          /\ UNCHANGED <<revision,clear,grant>>
       \/ /\ \E pool \in clear : clear' = clear \ {pool}
          /\ UNCHANGED <<revision,trusted,grant>>
    /\ UNCHANGED <<phase,pin,staged,hidden,audit,preserved,interrupted>>
Crash ==
    /\ phase = "Staging" /\ staged # {} /\ ~interrupted
    /\ staged' = {} /\ interrupted' = TRUE
    /\ UNCHANGED <<phase,revision,pin,trusted,clear,grant,hidden,audit,preserved>>
Publish ==
    /\ phase = "Staging" /\ staged # {}
    /\ (staged = Sources \/ Fault = "Partial")
    /\ (trusted = Sources \/ Fault = "SkipPin")
    /\ (clear = Sources \/ Fault = "IgnoreWork")
    /\ (revision = pin \/ Fault = "IgnoreHead")
    /\ (grant \/ Fault = "SkipAuth")
    /\ phase' = "Published" /\ hidden' = staged
    /\ audit' = IF Fault = "NoAudit" THEN {} ELSE staged
    /\ preserved' = IF Fault = "Delete" THEN {} ELSE preserved
    /\ UNCHANGED <<revision,pin,trusted,clear,grant,staged,interrupted>>
Next == Plan \/ Stage \/ Invalidate \/ Crash \/ Publish \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeBulk ==
    /\ preserved = Sources /\ audit = hidden
    /\ (phase # "Published" => hidden = {})
    /\ (phase = "Published" => (hidden = Sources /\ clear = Sources
          /\ trusted = Sources /\ grant /\ pin = revision))
NeverCommit == ~(phase = "Published" /\ ~interrupted)
NeverResume == ~(phase = "Published" /\ interrupted)
NeverRevoked == ~(staged = Sources /\ ~grant)
NeverPending == ~(staged = Sources /\ clear = {"A"})
NeverStale == ~(staged = Sources /\ revision # pin)
NeverUntrusted == ~(staged = Sources /\ trusted = {"B"})
NeverPartial == ~(staged = {"A"} /\ hidden = {})
=============================================================================
