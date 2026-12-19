----------------------------- MODULE Renewals -----------------------------
EXTENDS Naturals, Sequences
CONSTANT Fault
VARIABLE x
v == <<x>>
(* One asset after the last protected ordinary request. The other asset owns
   independent credit and may still need its last paid exit. An earlier user
   may already have consumed the only shared slot. *)
Init ==
  \E used \in 0..1, outcome \in {"released", "unknown", "dust"} :
  x = [used |-> used, prior |-> used, first |-> outcome,
       free |-> IF outcome = "unknown" THEN 0 ELSE IF outcome = "dust" THEN 1 ELSE 3,
       reserved |-> IF outcome = "unknown" THEN 3 ELSE 0, stage |-> outcome,
       seq |-> 0, high |-> 1, rows |-> <<>>, paid |-> 0, fee |-> 1, offer |-> 1,
       armed |-> FALSE, sent |-> 0, wait |-> FALSE, blocked |-> FALSE,
       stale |-> FALSE, wrong |-> FALSE, reused |-> FALSE, early |-> FALSE,
       evidence |-> FALSE, kept |-> FALSE, badfee |-> FALSE, other |-> 3]
Consent ==
  /\ x.stage = "released"
  /\ x' = [x EXCEPT !.offer = x.fee, !.armed = TRUE]
ChangeFee == x' = [x EXCEPT !.fee = 3 - x.fee]
Policy == x' = [x EXCEPT !.blocked = ~x.blocked]
Tick == x' = [x EXCEPT !.wait = FALSE]
(* id 1 protected and id 2 shared. Faults represent a transition that
   violates the condition even when all other guards remain intact. *)
Renew ==
  /\ x.seq < 2 /\ (x.seq = 0 \/ x.used = 0 \/ Fault = "quota")
  /\ (x.stage = "released" \/ (x.stage = "dust" /\ Fault = "dust"))
  /\ (x.armed \/ Fault \in {"caller","dust"}) /\ (~x.blocked \/ Fault = "policy")
  /\ (x.offer = x.fee \/ Fault = "fee")
  /\ (x.free > x.fee \/ Fault = "dust") /\ x.reserved = 0
  /\ (~x.wait \/ Fault = "early")
  /\ x' = [x EXCEPT !.seq = @ + 1, !.stage = "reserved",
     !.used = @ + x.seq, !.free = IF Fault = "double" THEN @ ELSE 0,
     !.reserved = x.free, !.wait = TRUE, !.armed = FALSE,
     !.stale = x.offer # x.fee, !.wrong = ~x.armed \/ x.blocked,
     !.early = x.wait, !.high = IF Fault = "id" THEN 2 ELSE @,
     !.rows = Append(@, x.seq+1)]
Send ==
  /\ x.stage = "reserved" /\ ~x.blocked
  /\ x' = [x EXCEPT !.stage = "sent", !.sent = @ + 1]
Refund ==
  /\ x.stage = "sent"
  /\ x' = [x EXCEPT !.stage = "released", !.free = x.reserved, !.reserved = 0,
       !.badfee = @ \/ x.offer # x.fee]
Lost ==
  /\ x.stage = "sent" /\ x' = [x EXCEPT !.stage = "uncertain"]
BadTimeout ==
  /\ x.stage \in {"unknown","uncertain"} /\ Fault = "timeout"
  /\ x' = [x EXCEPT !.free = x.reserved, !.reserved = 0, !.stage = "released"]
Pay ==
  /\ x.stage \in {"sent","uncertain"} /\ x.sent = x.seq
  /\ x' = [x EXCEPT !.paid = x.reserved, !.stage = "paid", !.reserved = 0,
                   !.evidence = x.stage = "uncertain"]
Replay ==
  /\ x.seq > 0
  /\ x' = [x EXCEPT !.reused = Fault = "memo"]
Keep ==
  /\ ~x.kept /\ x.stage \in {"released","paid","uncertain"}
  /\ x' = [x EXCEPT !.kept = TRUE]
Other == x' = [x EXCEPT !.other = 0]
Next == Consent \/ ChangeFee \/ Policy \/ Tick \/ Renew \/ Send \/ Refund \/ Lost
        \/ BadTimeout \/ Pay \/ Replay \/ Keep \/ Other \/ UNCHANGED v
Spec == Init /\ [][Next]_v
Solvent ==
  /\ x.free + x.paid + x.reserved = IF x.first = "dust" THEN 1 ELSE 3
  /\ (x.first = "dust" => x.free = 1)
  /\ (x.first = "unknown" => x.reserved = 3)
  /\ (x.stage \in {"sent","reserved","uncertain"} => x.reserved = 3 /\ x.free = 0)
  /\ x.high = 1 /\ x.used <= 1 /\ Len(x.rows) = x.seq
  /\ ~x.stale /\ ~x.wrong /\ ~x.reused /\ ~x.early
  /\ x.sent <= x.seq /\ (x.seq > 0 => x.rows[x.seq] = x.seq)
NeverPaid == x.paid = 0
NeverRecovered == ~x.evidence
NeverProtected == ~(x.prior = 1 /\ x.kept /\ x.paid = 3 /\ x.other = 0)
NeverShared == ~(x.seq = 2 /\ x.paid = 3 /\ x.other = 0)
NeverRepriced == ~(x.badfee /\ x.seq = 2 /\ x.paid = 3)
NeverHeld == ~(x.stage = "uncertain" /\ x.other = 0)
NeverDrained == ~(x.stage = "released" /\ x.seq = 2 /\ x.free = 3)
=============================================================================
