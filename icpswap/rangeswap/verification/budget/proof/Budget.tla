--------------------------- MODULE Budget ---------------------------
EXTENDS Naturals
CONSTANT Bug
VARIABLES liquid, pending, drift, alert, done
v == <<liquid,pending,drift,alert,done>>
Init ==
  /\ liquid \in 0..5 /\ pending \in 0..2
  /\ drift \in BOOLEAN /\ alert = "Unknown" /\ done = FALSE
Read ==
  /\ ~done
  /\ LET spend == CASE Bug="Total" -> liquid + 2 [] Bug="Older" -> liquid + 1 [] OTHER -> liquid
         exits == IF Bug="Omit" THEN 0 ELSE pending
     IN alert' = IF drift /\ Bug # "Stale" THEN "Unknown"
                 ELSE IF spend < 1+exits THEN "Reserve"
                 ELSE IF spend < 2+exits THEN "Limit" ELSE "Covered"
  /\ done'=TRUE /\ UNCHANGED <<liquid,pending,drift>>
Next == Read \/ (done /\ UNCHANGED v)
Spec == Init /\ [][Next]_v
Budgeted ==
  /\ (alert="Covered" => (~drift /\ liquid>=2+pending))
  /\ (drift => alert="Unknown")
  /\ (done /\ ~drift /\ liquid<1+pending => alert="Reserve")
NeverReserve == ~(alert="Reserve" /\ pending=2)
NeverLimited == ~(alert="Limit" /\ pending=1)
NeverCovered == ~(alert="Covered" /\ pending=2)
NeverDrift == ~(done /\ drift /\ alert="Unknown")
=============================================================================
