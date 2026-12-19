# D-06 · Limit price admission before staging

**Future design only.** [PriceAdmission.tla](PriceAdmission.tla) checks the original price predicate and a proposed custody rule in parallel. The v13 exchange and its release evidence are unchanged. [The source comparison](../REFERENCE.md) covers the surrounding journeys.

## What the customer can expect upstream

The [original price check](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L13891-L13986) runs after positive quantity and price checks and before liquidity or funding validation. A missing pool or a zero reference bypasses this price check. A positive reference applies even when the AMM is disabled. This predicate does not check observation age.

For a positive mark m and submitted limit p in E8 ticks, the checks run in order.

1. Refuse a limit above 100 × m, then one with 100 × p below m. Exact boundaries pass.
2. A bid crosses when p reaches or exceeds the lowest ask. An ask crosses when p reaches or falls below the highest bid. An empty opposite side cannot cross.
3. Only a crossing limit must lie within floor(m × 500 / 10,000) ticks of the mark in **either** direction. Equality passes. The distance is measured from the submitted limit.

The [original book lookup](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/lib/OrderBook.mo#L497-L548) selects open and partially filled opposite orders. It can include the caller’s own order, AMM quotes and expired entries awaiting a sweep. A same-side parent cannot itself be the opposite quote. [Replacement](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L14149-L14174) cancels first. A normal price refusal leaves the customer flat, with the old hold released and no successor.

These are derived boundary fixtures for the price check. Like the [upstream collar scenarios](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/tests/test_price_collar.sh), they separate crossing from resting bids and asks. The upstream script places orders on a configured venue. We read it as source only.

| Mark | Proposed limit | Opposite | Result |
|---:|---|---|---|
| 1,001 | Bid or ask 10, 11, 100,100, 100,101 | Empty | Reject, pass, pass, reject |
| 1,001 | Bid 950, 951, 1,051, 1,052 | Ask 900 | Reject, pass, pass, reject |
| 1,001 | Ask 950, 951, 1,051, 1,052 | Bid 1,100 | Reject, pass, pass, reject |
| 1,001 | Bid 1,052 | Ask 1,053 then 1,052 | Pass then reject |
| 1,001 | Ask 950 | Bid 949 then 950 | Pass then reject |
| 19 | Bid 18, 19, 20 | Ask 17 | Reject, pass, reject |
| 20 | Bid 19, 21 | Ask 17 | Both pass |
| 1,001 | Bid 1,001 | Ask 11 | Pass |

**The last row matters for fairness.** The incoming limit passes even though the opposing quote is far below the mark. A guard on the submitted limit alone gives no execution-price guarantee. Marketability may also change while a staged order waits. Any proposed constraint on actual fills needs its own release and matching analysis.

## Proposed local custody choices

The local branch uses the wallet book without AMM quotes and excludes a quote at its expiry. A positive publication in the reviewed epoch must have a nonzero round and an observation timestamp no later than its application, with application no later than the current turn. Observation age 180 seconds passes. Age 181, a future application, a different epoch, a missing publication or a zero mark prevents cancellation. The model assumes authentication of the supplied publication and comparable units. Mapping a synthetic USD mark to a ckUSDC price would need an explicit conversion policy. This model does not establish parity between those assets. This stricter preflight would make replacement unavailable before the first usable publication. A direct cancellation needs to stay available separately.

**Approval binds the proposed rule.** A preview changes no balance. A new authorization would use rule 2 and identify the original order, new key, market, side, quantity, limit, deadline, epoch, publication round, mark, quote conversion and best opposite price. Zero means no open opposite quote. In this example the order identifiers, quantity and market are fixed. Conversion 1 identifies an agreed local test mapping. It gives no assurance of USD parity. Legacy v13 staged replacement receipts remain under rule 1.

A change to the publication, conversion or best opposing price before acceptance stops this proposed replacement before cancellation. For example, a 1,052 bid reviewed with an empty opposite book requires a fresh review when an ask at 1,000 arrives. This protects the parent at the cost of more refusals in a fast market. The model tests the price at the top of the book. Another order at that same price can replace the original quote without changing this evidence. The approval gives no guarantee of depth.

Once the preflight passes, the model checks the price on the cancellation projection and then funding. A price or funding refusal commits a cancellation-only receipt. Successful placement reserves one full lot without an immediate trade. At 1,052 the bid hold is 1,054. At 20,000 an empty book allows the price but 15,000 available atoms cannot fund it.

**Reserve units.** One model lot represents 100 whole base tokens. This makes one E8 tick worth one ckUSDC atom, before the 10 bps bid fee allowance. In ordinary units a bid for one whole token at 105 requires 105,105,000 ckUSDC atoms. The [native comparison](native_units.py) exercises the pinned v13 Rust admission, input selection and reserve functions on a small in-memory wallet. It compares 152 reserve cases across all four markets and 456 wallet decisions, using exactly enough, one atom short and one extra. It checks every balance on a shortfall. This exercise covers the existing reserve math only.

**Retry and rejection.** A single journal entry pins the original terms, reference, opposing price, rule, time and result. An exact retry after a changed publication, changed book or elapsed deadline returns the saved receipt. Changed terms conflict. A trapped turn commits neither the cancellation nor the successor. The runner compares the full saved and returned records, including the original observation and application times. Malformed, stale, future and rotated-epoch inputs are separate timelines. Preflight stops do not claim a key. The absence of a receipt cannot establish that an earlier message will never arrive. A user must be able to seal or recover an unanswered key before approving a conflicting instruction. The lifecycle of that recovery and migration of legacy receipts still need separate checks.

## Reproduce locally

From the repository root with the cached RSX CLI 0.1.5 and local TLC JAR, run

    bash verification/priceadmission/model/rehearse.sh
    python3 -B verification/priceadmission/model/native_units.py
    python3 -B verification/priceadmission/motoko/replay.py --check

The [checked inventory](summary.json) records 90 states over 27 fixed timelines and 37 deliberate fault controls. The [runner](check.py) verifies the exact action sequence of every witness and control, the SDK and JAR digests, the invariant reported on each fault and queue exhaustion. The [offline RSX plan](verification.toml) repeats the bounded model and a trapped update. ICClock allows equal timestamps. ICIngress loses the response after a turn. ICRules handles rollback. Rechain replays the journal using the captured input to each action.

The [integer check](boundaries.py) compares unbounded products against division and absolute differences over 330,752 cases with 216 positive marks. For positive n, ceiling(n/100) equals 1 + floor((n−1)/100). Thus the wide checks can compare ceiling(p/100) to m and p to ceiling(m/100). The tight test compares the unsigned gap to floor(m/20). This avoids overflowing products or upper-bound sums. The fixtures include the original [$12.34 E8 example](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L14599) and neighbors of 128-bit arithmetic boundaries. To verify the original source digests as well, run

    python3 -B verification/priceadmission/model/boundaries.py --upstream /tmp/public-multidex

The boundary checker compares two arithmetic transcriptions. The separate [offline replay](../motoko/README.md) runs the pinned Motoko predicate. The model uses one market, a fixed wallet, one eligible parent and one successor key. It excludes matched fills, expiry service after admission, failed authorization, mark acquisition, fairness over transaction ordering, actual ledger operations and deployment qualification. Absent reference, automatic expiry handling and decision recovery are intentional policy differences. This evidence leaves implementation correspondence unresolved.
