----------------------------- MODULE Projection -----------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLE x
v == <<x>>

(* One transaction, zero, one or two settlement legs. The ordinary and
   renewal entry paths share the same output accounting. A pre-upgrade
   decision may lack a snapshot. All units are integer atoms. *)
Kinds == {"direct", "pull", "refund", "denied", "deposit", "withdraw", "renew",
          "mint", "increase", "claim", "reduce", "approval", "transfer", "place",
          "cancel", "execute"}
Funded == {"pull", "refund", "deposit", "denied"}
Burn == {"reduce", "cancel", "execute"}
LP == Burn \cup {"claim", "mint", "increase", "approval", "transfer", "place"}
Swap == {"direct", "pull", "refund"}
Requested == 5
Fee == 1
Used(k) == IF k \in {"direct", "pull"} THEN 4 ELSE 0
Residual(k) == IF k \in Swap THEN Requested - Used(k) ELSE 0
Gross(k,i) ==
  CASE k = "pull" -> IF i = 1 THEN 3 ELSE Residual(k)
    [] k = "refund" -> IF i = 1 THEN 0 ELSE Residual(k)
    [] k \in {"withdraw", "renew"} -> IF i = 1 THEN Requested ELSE 0
    [] k \in {"mint","increase"} -> IF i = 1 THEN 2 ELSE 1
    [] k \in Burn -> IF i = 1 THEN 4 ELSE 2
    [] k = "claim" -> IF i = 1 THEN 1 ELSE 2
    [] OTHER -> 0
Start(a) == IF a = 0 THEN "none" ELSE IF a <= Fee THEN "dust" ELSE "reserved"
Waiting == {"reserved","unknown","held"}
Settled == x.decided /\ (\A i \in 1..2: x.leg[i] \notin Waiting)

Init ==
  \E k \in Kinds, legacy \in BOOLEAN :
   x = [kind |-> k, legacy |-> legacy, decided |-> FALSE, market |-> 1, cached |-> 0,
        atCommit |-> 0, priorOwner |-> 0, originalPrincipal |-> 0, kept |-> FALSE,
        leg |-> [i \in 1..2 |-> "none"], lost |-> FALSE, unlocked |-> FALSE]

(* market 1 or 2 is the quote phase. market 3 or 4 is after the fill.
   Another market move may be committed before the final receipt. *)
Move ==
  /\ x.market \in {1,3}
  /\ x' = [x EXCEPT !.market = @ + 1]
(* A disabled or failed order may be increased before the owner's exit.
   The amount at placement was 2. A later exit could now report 3. *)
UnlockAndIncrease ==
  /\ x.kind = "cancel" /\ ~x.decided /\ ~x.unlocked
  /\ x' = [x EXCEPT !.unlocked = TRUE]
Commit ==
  /\ ~x.decided
  /\ LET head == IF x.kind \in {"direct","pull"} THEN x.market + 2 ELSE x.market
     IN x' = [x EXCEPT !.decided = TRUE, !.market = head, !.atCommit = head,
           !.cached = IF x.legacy THEN 0 ELSE IF Fault = "pre" THEN x.market ELSE head,
           !.priorOwner = IF x.kind = "transfer" THEN IF Fault = "spender" THEN 2 ELSE 1 ELSE 0,
           !.originalPrincipal = IF x.kind \in Burn THEN 3 ELSE 0,
           !.leg = [i \in 1..2 |-> Start(Gross(x.kind,i))]]
Finish ==
  \E i \in 1..2, verdict \in {"paid","released","unknown","held"}:
    /\ x.decided /\ x.leg[i] \in Waiting
    /\ (x.leg[i] = "unknown" => verdict = "paid")
    /\ x' = [x EXCEPT !.leg[i] = verdict, !.lost = @ \/ verdict = "unknown",
               !.cached = IF Fault = "late" /\ ~x.legacy THEN x.market ELSE @]
Keep ==
  /\ ~x.kept /\ x.decided
  /\ x' = [x EXCEPT !.kept = TRUE, !.cached = IF Fault = "clear" THEN 0 ELSE @]
Next == Move \/ UnlockAndIncrease \/ Commit \/ Finish \/ Keep \/ UNCHANGED v
Spec == Init /\ [][Next]_v

MarketValue == IF Fault = "legacy" /\ x.legacy THEN x.market ELSE x.cached
OwnerValue == IF x.legacy THEN 0 ELSE x.priorOwner
PrincipalValue == IF Fault = "principal" THEN Gross(x.kind,1) ELSE x.originalPrincipal
InputRest == IF Fault = "effective" THEN 0 ELSE Residual(x.kind)
OrderInput ==
  IF x.legacy \/ x.kind \notin {"place","cancel","execute"} THEN {}
  ELSE IF x.unlocked THEN IF Fault = "resize" THEN {3} ELSE {}
  ELSE {2}
LegValue(i) ==
  LET state == x.leg[i]
      paid == state = "paid"
      returned == state \in {"dust","released"}
      amount == Gross(x.kind,i)
  IN [receipt |-> IF paid /\ Fault # "zero" THEN {0} ELSE {},
      net |-> IF paid THEN amount - Fee ELSE 0,
      kept |-> IF returned /\ Fault # "dust" THEN amount ELSE 0]
Visible == Settled \/ (Fault = "unknown" /\ x.lost)
Faithful ==
  /\ Visible => Settled
  /\ x.decided => MarketValue = (IF x.legacy THEN 0 ELSE x.atCommit)
  /\ Settled /\ x.kind = "transfer" /\ ~x.legacy => OwnerValue = 1
  /\ Settled /\ x.kind \in Burn /\ ~x.legacy => PrincipalValue = 3
  /\ Settled /\ x.kind \in Swap => Used(x.kind) + InputRest = Requested
  /\ Settled => OrderInput \subseteq {2}
  /\ Settled /\ ~x.legacy /\ x.kind = "execute" => OrderInput = {2}
  /\ Settled => (\A i \in 1..2:
      /\ LegValue(i).receipt = (IF x.leg[i] = "paid" THEN {0} ELSE {})
      /\ LegValue(i).net + LegValue(i).kept +
         (IF x.leg[i] = "paid" THEN Fee ELSE 0) = Gross(x.kind,i))
NeverDeferred == ~(Settled /\ x.kind = "pull" /\ x.atCommit # x.market /\ ~x.legacy)
NeverBlockZero == ~(Settled /\ x.kind = "renew" /\ LegValue(1).receipt = {0})
NeverLegacy == ~(Settled /\ x.kept /\ x.legacy /\ x.kind = "reduce")
NeverSpender == ~(Settled /\ x.kind = "transfer" /\ ~x.legacy)
NeverRecovered == ~(Settled /\ x.kept /\ x.lost /\ x.kind = "execute")
NeverDust == ~(Settled /\ x.kind = "mint" /\ LegValue(2).kept = Fee)
NeverRefunded == ~(Settled /\ x.kind = "refund" /\ LegValue(2).kept = Requested)
NeverDenied == ~(Settled /\ x.kind = "denied")
NeverResized == ~(Settled /\ ~x.legacy /\ x.unlocked /\ OrderInput = {})
=============================================================================
