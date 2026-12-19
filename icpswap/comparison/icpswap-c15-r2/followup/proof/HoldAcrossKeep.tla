---------------------------- MODULE HoldAcrossKeep ----------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLE s
\* One withdrawal from pool C14. The receiver canister itself does not change.
Init == s = [stage |-> "Credit", image |-> 14, pin |-> 14, request |-> 1,
             owner |-> "Receiver", available |-> 7, held |-> 0, debits |-> 0,
             wallet |-> 0, denied |-> FALSE, retried |-> FALSE, verified |-> FALSE]

Reserve == /\ s.stage = "Credit"
           /\ s' = [s EXCEPT !.stage = "Reserved", !.available = 0, !.held = 7]
BadFee == /\ s.stage = "Reserved"
          /\ s' = [s EXCEPT !.stage = "Refused"]
Pause == /\ s.stage = "Refused"
         /\ s' = [s EXCEPT !.stage = "Paused"]
Keep == /\ s.stage = "Paused"
        /\ s' = [s EXCEPT !.stage = "Restored", !.image = 15,
                    !.held = IF Fault = "Drop" THEN 0 ELSE @,
                    !.owner = IF Fault = "Rebind" THEN "Other" ELSE @]
Register == /\ s.stage = "Restored"
            /\ s' = [s EXCEPT !.stage = "Ready", !.pin = 15]
DenyOther == /\ s.stage = "Ready" /\ ~s.denied
             /\ s' = [s EXCEPT !.denied = TRUE]
Resume == /\ s.stage = "Ready" /\ s.pin = s.image /\ s.owner = "Receiver"
          /\ s' = [s EXCEPT !.stage = "Sent"]
\* The ledger can pay with or without a readable reply, or make no payment.
Paid == /\ s.stage = "Sent"
        /\ s' = [s EXCEPT !.stage = "Paid", !.debits = @ + 1,
                     !.held = 0, !.wallet = @ + 4]
Lost == /\ s.stage = "Sent"
        /\ \E n \in 0..1 :
             s' = [s EXCEPT !.stage = "Unknown", !.debits = @ + n,
                         !.wallet = @ + 4*n, !.held = IF Fault = "Timeout" THEN 0 ELSE @]
Verify == /\ s.stage = "Unknown" /\ s.debits = 1
          /\ s' = [s EXCEPT !.stage = "Paid", !.held = 0, !.verified = TRUE]
Retry == /\ s.stage \in {"Paid", "Unknown"} /\ ~s.retried
         /\ LET extra == IF Fault = "Resend" THEN 1 ELSE 0 IN
              s' = [s EXCEPT !.retried = TRUE, !.debits = @ + extra,
                         !.wallet = @ + 4*extra]
Idle == /\ s.stage \in {"Paid", "Unknown"} /\ UNCHANGED s
Next == Reserve \/ BadFee \/ Pause \/ Keep \/ Register \/ DenyOther \/ Resume
          \/ Paid \/ Lost \/ Verify \/ Retry \/ Idle
Spec == Init /\ [][Next]_s

SafeKeep ==
  /\ s.owner = "Receiver" /\ s.request = 1
  /\ s.debits \in 0..1 /\ s.wallet = 4*s.debits
  /\ s.available = (IF s.stage = "Credit" THEN 7 ELSE 0)
  /\ s.held = (IF s.stage \in {"Credit","Paid"} THEN 0 ELSE 7)
  /\ s.available + s.held + (IF s.stage = "Paid" THEN s.wallet + 3 ELSE 0) = 7
  /\ (s.stage = "Paid" => s.debits = 1)
  /\ (s.stage \in {"Sent","Unknown","Paid"} => s.image = 15 /\ s.pin = 15)
  /\ (s.debits > 0 => s.stage \in {"Paid","Unknown"})

NeverRestored == ~(s.stage = "Restored" /\ s.held = 7 /\ s.image = 15 /\ s.pin = 14)
NeverPaidReplay == ~(s.stage = "Paid" /\ s.retried /\ s.denied /\ s.wallet = 4)
NeverUnpaid == ~(s.stage = "Unknown" /\ s.retried /\ s.debits = 0 /\ s.held = 7)
NeverHidden == ~(s.stage = "Unknown" /\ s.retried /\ s.debits = 1 /\ s.held = 7)
NeverVerified == ~(s.stage = "Paid" /\ s.verified /\ s.retried /\ s.wallet = 4)
=============================================================================
