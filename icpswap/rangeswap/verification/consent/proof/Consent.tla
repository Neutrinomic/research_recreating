------------------------------ MODULE Consent -----------------------------
EXTENDS Naturals
CONSTANT Bug
VARIABLES request, shown, authority, probes, answered
vars == <<request, shown, authority, probes, answered>>
\* Matching means all normalized fields, including any explicit subaccount.
Returns == [kind: {"pair","foreign"}, saved: {"none","mine","other"},
           terms: {"same","changed"}, expired: BOOLEAN, trusted: BOOLEAN]
Holds == [kind: {"hold"}, saved: {"none","mine","other"},
         state: {"held","released","assigned","unknown"}]
Swaps == [kind: {"wallet"}, minimum: 0..4, fee: 0..3]
Orders == [kind: {"order"}, side: {"upper","lower"}, tick: 0..4]
Init ==
    /\ request \in Returns \cup Holds \cup Swaps \cup Orders
    /\ shown = "pending" /\ answered=FALSE
    /\ authority = 0 /\ probes = 0

\* Concrete order range [1,3) with the requested limit tick 2.
Preview(r) ==
    CASE r.kind="hold" ->
        IF (r.saved="mine" \/ Bug="Leak") /\ r.state="held" THEN "gross credit" ELSE "refused"
      [] r.kind="wallet" ->
        [ minimum |-> IF Bug="Fee" THEN r.minimum
                      ELSE IF r.minimum>r.fee THEN r.minimum-r.fee ELSE 0,
          warn |-> r.minimum<=r.fee, zero |-> r.minimum=0 ]
      [] r.kind="order" ->
        IF r.side="upper" THEN r.tick >= (IF Bug="Limit" THEN 2 ELSE 3)
                          ELSE r.tick < (IF Bug="Limit" THEN 2 ELSE 1)
      [] OTHER ->
        IF r.saved="mine" THEN
            IF r.terms="same" \/ Bug="Guess" THEN "replay" ELSE "refused"
        ELSE IF r.expired \/ (r.kind="foreign" /\ ~r.trusted) THEN "refused" ELSE "new"
Answer ==
    /\ ~answered /\ answered'=TRUE
    /\ shown'=Preview(request)
    /\ probes'=IF Bug="Probe" /\ request.kind="foreign" THEN 1 ELSE 0
    /\ UNCHANGED <<authority, request>>
Spec == Init /\ [][Answer \/ UNCHANGED vars]_vars

Bound ==
    /\ probes = 0 /\ authority = 0
    /\ answered =>
        LET r == request IN
        CASE r.kind="hold" -> (shown="gross credit") = (r.saved="mine" /\ r.state="held")
          [] r.kind="wallet" ->
            /\ (shown.minimum=0) = (r.minimum <= r.fee)
            /\ shown.minimum>0 => shown.minimum+r.fee=r.minimum
            /\ shown.warn=(r.minimum<=r.fee)
            /\ shown.zero=(r.minimum=0)
          [] r.kind="order" -> shown=(IF r.side="upper" THEN r.tick>=3 ELSE r.tick<1)
          [] OTHER ->
            /\ (shown="replay") = (r.saved="mine" /\ r.terms="same")
            /\ shown="new" => (r.saved#"mine" /\ ~r.expired /\ (r.kind="pair" \/ r.trusted))
NeverReplay == ~(request.kind="foreign" /\ request.expired /\ shown="replay")
NeverRefused == ~(request.kind="hold" /\ request.saved="other" /\ shown="refused")
NeverVisible == ~(request.kind="hold" /\ shown="gross credit")
NeverDust == ~(request.kind="wallet" /\ answered /\ shown.warn)
NeverFar == ~(request.kind="order" /\ request.tick=3 /\ answered /\ shown=TRUE)
=============================================================================
