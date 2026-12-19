------------------------------ MODULE Explain ------------------------------
EXTENDS Naturals
CONSTANT Bug
VARIABLES method, prior, invalid, response, high, writes
vars == <<method, prior, invalid, response, high, writes>>
RequestId == 5
Before == IF prior = "New" THEN 2 ELSE 8
Init ==
    /\ method \in {"submit", "liquidity"}
    /\ prior \in {"New", "Same", "Changed", "Retired"}
    /\ invalid \in IF method="submit"
                    THEN {"none", "expired", "expiry_too_far", "stale_fee", "amount_at_or_below_fee"}
                    ELSE {"none", "expired", "expiry_too_far", "stale_fee"}
    /\ high = Before
    /\ writes = 0
    /\ response = [code |-> 255, reason |-> "pending"]

\* The legacy methods perform exact replay and conflict checks before expiry.
\* A trade rejects a retired ID before validation. LP does it afterwards.
Legacy ==
    CASE prior="Same" -> 0
      [] prior="Changed" -> 2
      [] prior="Retired" /\ method="submit" -> 3
      [] invalid # "none" -> 1
      [] prior="Retired" -> 3
      [] OTHER -> 0

Expected ==
    CASE Legacy=0 -> "accepted"
      [] Legacy=2 -> "conflict"
      [] Legacy=3 -> "retired"
      [] OTHER -> invalid
First == prior="New" /\ invalid="none"
Answer ==
    LET code == IF Bug="Early" /\ invalid="expired" THEN 1 ELSE Legacy
        description == IF Bug="Conflate" /\ code=1 THEN "invalid_terms" ELSE Expected
        persist == code=0 /\ (prior="New" \/ Bug="Replay")
    IN /\ response.code = 255
       /\ response' = [code |-> code, reason |-> description]
       /\ high' = IF persist THEN RequestId ELSE high
       /\ writes' = IF persist THEN writes + 1 ELSE writes
       /\ UNCHANGED <<method,prior,invalid>>
Spec == Init /\ [][Answer \/ UNCHANGED vars]_vars
SameDecision ==
    response.code # 255 =>
        /\ response.code = Legacy /\ response.reason = Expected
        /\ high = (IF First THEN RequestId ELSE Before)
        /\ writes = (IF First THEN 1 ELSE 0)
NeverReplay == ~(prior="Same" /\ invalid="expired" /\ response.code=0)
NeverAccepted == ~(writes=1 /\ response.code=0)
NeverExpired == ~(method="liquidity" /\ response.reason="expired")
NeverStale == ~(response.reason="stale_fee")
NeverFeeBound == ~(response.reason="amount_at_or_below_fee")
=============================================================================
