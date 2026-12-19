---------------------- MODULE CreatorCapacity ----------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES version, action, ordinary, left, right, pending, full,
          epochs, phase, stale, sent, scanned
facts == <<version, action, ordinary, left, right, pending, full, epochs>>
vars == <<facts, phase, stale, sent, scanned>>
Init ==
  /\ version \in {"legacy","half","both"}
  /\ action \in {"issue","return","withdraw","reconcile"}
  /\ ordinary \in 0..3 /\ left \in 0..6
  /\ right \in 0..1 /\ pending \in BOOLEAN /\ full \in BOOLEAN
  /\ epochs \in BOOLEAN /\ phase = "new" /\ stale = FALSE /\ sent = FALSE /\ scanned = FALSE

\* Two protected attempts abstract the deployed four. One issue requires
\* room for both creation and a possible return. left counts available IDs.
Tail == ordinary = 0 \/ left <= right + 2
Fit == CASE action = "reconcile" -> pending
         [] action = "issue" -> ordinary >= 2 /\ right = 0 /\ left >= 5
         [] action = "return" -> right = 1 /\ left >= 1
         [] OTHER -> left > 0 /\ (~Tail \/ (full /\ right = 0 /\ ~pending))
Bounded == version = "legacy" \/ ~scanned
Fresh == version = "legacy" \/ (version = "both" /\ epochs /\ Fit)
SafeCreatorCapacity == Bounded /\ (sent => (Fresh /\ ~stale))

Review ==
  /\ phase = "new" /\ phase' = "review"
  /\ scanned' = (version = "legacy" \/ Fault = "scan")
  /\ UNCHANGED <<facts, stale, sent>>
Drift ==
  /\ phase = "review" /\ ~stale /\ stale' = TRUE
  /\ UNCHANGED <<facts, phase, sent, scanned>>
Try ==
  /\ phase = "review" /\ phase' = "closed"
  /\ sent' = Dispatched(TRUE,0,
       (~stale \/ Fault = "stale")
       /\ (version = "legacy" \/
           ((version = "both" \/ Fault = "downgrade")
            /\ (epochs \/ Fault = "epochs")
            /\ (Fit \/ (action = "withdraw" /\ Fault = "tail")
                     \/ (action = "issue" /\ Fault = "reuse")))), TRUE)
  /\ UNCHANGED <<facts, stale, scanned>>
Next == Review \/ Drift \/ Try \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
NeverLegacy == ~(sent /\ version = "legacy")
NeverIssue == ~(sent /\ version = "both" /\ action = "issue" /\ ordinary = 3)
NeverExit == ~(sent /\ version = "both" /\ action = "withdraw" /\ left = 1)
NeverRecover == ~(sent /\ version = "both" /\ action = "reconcile" /\ left = 0)
NeverReject == ~(phase = "closed" /\ stale /\ ~sent /\ Fresh)
====================================================================
