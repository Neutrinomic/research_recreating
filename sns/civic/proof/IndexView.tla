-------------------------- MODULE IndexView ---------------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES ledger, synced, pin, state, bad
vars == <<ledger,synced,pin,state,bad>>
Init == /\ ledger \in 0..3 /\ synced \in 0..3 /\ pin \in BOOLEAN
        /\ state="Read" /\ bad=FALSE
Read(up,before,after,balance,append,proof,row) ==
  /\ state="Read"
  /\ LET ID == pin /\ before /\ after
         current == ID /\ up /\ synced=ledger /\ balance /\ ~append
         target == (pin \/ Fault="Substitution") /\ ((before /\ after) \/ Fault="Mismatch")
         matches == synced=ledger \/ (Fault="Count" /\ synced+1=ledger)
                      \/ (Fault="Ahead" /\ synced>ledger)
         report == target /\ (up \/ Fault="Offline") /\ matches /\ (balance \/ Fault="Balance")
                       /\ (~append \/ Fault="Changed")
         paid == proof \/ (row /\ Fault="Receipt")
     IN /\ bad'=((current#report) \/ (paid#proof))
        /\ state'=CASE ~pin -> "Unsupported"
                      [] ~up -> "Offline"
                      [] ~ID -> "Mismatch"
                      [] append -> "Changed"
                      [] synced<ledger -> "Lag"
                      [] synced>ledger \/ ~balance -> "Diverged"
                      [] ledger=0 -> "Empty"
                      [] OTHER -> "Matched"
  /\ UNCHANGED <<ledger,synced,pin>>
Next == (\E u,b,a,x,t,p,r \in BOOLEAN: Read(u,b,a,x,t,p,r)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
IndexViewSafe == bad=FALSE
NeverNone == state#"Unsupported"
NeverDown == state#"Offline"
NeverRebind == state#"Mismatch"
NeverLag == state#"Lag"
NeverRace == state#"Changed"
NeverDiverge == state#"Diverged"
NeverEmpty == state#"Empty"
NeverMatch == state#"Matched"
=============================================================================
