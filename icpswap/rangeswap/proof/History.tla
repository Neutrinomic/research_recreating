----------------------------- MODULE History -----------------------------
EXTENDS Naturals, Sequences
H == INSTANCE ICRCHistory
CONSTANT IgnoreMemo
VARIABLES paidAt, reader, receipt, reserve, event
vars == <<paidAt, reader, receipt, reserve, event>>

\* J17/J18. A 2-atom output lost its callback. The ledger may contain the
\* exact payment at index 0 or 1, or only unrelated payments (paidAt = 2).
\* Its certificate checks and canonical block digest are symbolic inputs.
Expected == [kind |-> "transfer", src |-> "pool", dst |-> "Ada",
             net |-> 1, fee |-> 1, memo |-> "swap7.output"]
Payload(i) == IF i = paidAt THEN Expected
              ELSE [Expected EXCEPT !.memo = IF i = 0 THEN "swap6.output" ELSE "swap8.output"]
Digest(b) == Append(b.phash, b.value)
Valid(b) == b.value.kind = "transfer" /\ b.value.net \in Nat /\ b.value.fee \in Nat
First == H!Add(H!Start, Payload(0), Digest)
Log == H!Archive(H!Add(First, Payload(1), Digest), 1)
Checkpoint(n) == H!Tip(CASE n = 0 -> H!Start [] n = 1 -> First [] OTHER -> Log, Digest)
Init ==
    /\ paidAt \in 0..2
    /\ reader = H!Reader(Checkpoint(0))
    /\ receipt = <<>> /\ reserve = 2 /\ event = "Unknown"

\* A certified prefix may be shorter than the ledger. Absence provides
\* no authority to release the reservation or dispatch a new payment.
Offer ==
    /\ reader.phase = "idle" /\ receipt = <<>>
    /\ \E n \in 1..2, why \in {"Ok", "WrongLedger", "Expired", "Untrusted"} :
        LET cert == [ledger |-> IF why = "WrongLedger" THEN "X" ELSE "Y",
                     authentic |-> why # "Untrusted", fresh |-> why # "Expired",
                     last_block_index |-> n-1, last_block_hash |-> Checkpoint(n).hash]
        IN /\ reader' = H!Pin(reader, "Y", cert)
           /\ event' = IF why = "Ok" THEN "Offered"
                       ELSE IF reader' = reader THEN "BadTip" ELSE "Invalid"
    /\ UNCHANGED <<paidAt, receipt, reserve>>

Read ==
    /\ reader.phase = "reading"
    /\ LET i == reader.left - 1
           b == IF H!Route(Log, i) = "archive" THEN Log.archive[i+1] ELSE Log.local[i]
       IN \E changed \in BOOLEAN :
            LET returned == IF changed THEN [b EXCEPT !.value.net = 99] ELSE b
            IN /\ reader' = H!Present(reader, i, returned, Digest, Valid)
               /\ event' = IF changed /\ reader' # reader THEN "Invalid" ELSE "Read"
    /\ UNCHANGED <<paidAt, receipt, reserve>>

Matches(p) == IF IgnoreMemo THEN [p EXCEPT !.memo = Expected.memo] = Expected
              ELSE p = Expected
Finish ==
    /\ reader.phase # "idle"
    /\ LET out == H!Finish(reader)
           ids == {j \in DOMAIN out.batch : Matches(out.batch[j].value)}
           found == ids # {}
       IN /\ reader' = H!Reader(out.checkpoint)
          /\ receipt' = IF found THEN <<reader.saved.count + (CHOOSE j \in ids : TRUE) - 1>>
                        ELSE receipt
          /\ reserve' = IF found THEN 0 ELSE reserve
          /\ event' = IF reader.phase # "verified"
                      THEN IF Len(reader.pending) > 0 THEN "Partial" ELSE "Empty"
                      ELSE IF ~found THEN "WrongReceipt"
                      ELSE IF reader.saved.count = 1 THEN "Extended" ELSE "Recovered"
    /\ UNCHANGED paidAt

Next == Offer \/ Read \/ Finish \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Compare against ledger truth, independently of Matches and the reader.
SafeEvidence ==
    /\ event # "Invalid"
    /\ reader.saved = Checkpoint(reader.saved.count)
    /\ receipt = (IF paidAt < reader.saved.count THEN <<paidAt>> ELSE <<>>)
    /\ reserve = (IF receipt = <<>> THEN 2 ELSE 0)
    /\ (event \in {"BadTip", "WrongReceipt", "Partial"} => reserve = 2)

NeverArchivedZero == ~(receipt = <<0>> /\ reader.saved.count = 2)
NeverWrongReceipt == ~(event = "WrongReceipt" /\ reader.saved.count = 2 /\ reserve = 2)
NeverBadTip == ~(event = "BadTip" /\ reserve = 2)
NeverPartial == ~(event = "Partial" /\ reserve = 2)
NeverRecovered == ~(event = "Extended" /\ receipt = <<1>> /\ reader.saved.count = 2)
===========================================================================
