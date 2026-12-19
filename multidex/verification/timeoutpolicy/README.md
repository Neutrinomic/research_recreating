# T-03 proposal for a price stall

**Initial design.** The [local extension](../stall/API.md) implements the wallet-only case. The [service refinement](../stallpolicy/README.md) checks a later publication before a stall decision. Use that model for the installed ordering rule. This earlier experiment allows fresh and timeout processing to compete independently and includes hypothetical AMM, shield and pool inputs.

The [short custody policy](../../MULTIDEX.md#wait-for-a-later-price-round) stops execution at the customer's original cutoff, at most 15 seconds after submission. A submitter who already consented to that policy must keep those terms through an upgrade. The [original service](../orderhandles/TIMEOUT.md) has a separate 15-second price timeout. This directory explores adding an explicitly authorized longer cutoff. It changes no exchange method, installed code or pending order.

## Customer choice under review

Imagine a customer places a bid for two units at 12 ckUSDC. They agree to wait up to 20 seconds, with user-only matching permitted after the first 15. A valid reference of 10 tightens the fallback buy ceiling to 10.20. One eligible ask is available at 10.15. An earlier AMM quote and a recently protected owner both offer better prices, but fallback must skip them. Another quote belongs to the customer's own pool and cannot trade against the wallet.

| What happened | Held for the bid | Paid including buyer fee | Released to free balance |
|---|---:|---:|---:|
| Accepted under original cap | 24.024 | 0 | 0 |
| User-only pass fills one unit | 10.2102 | 10.16015 | 3.65365 |
| Customer cancels the rest | 0 | 10.16015 | 13.86385 |

The last column is cumulative. A cancellation returns only the remaining 10.2102. A late price response cannot recreate the bid. The customer should see both the submitted limit of 12 and the effective resting limit of 10.20. The [current join](../../exchange/src/spot/query/stage_views.rs) recomputes the effective price from the receipt, which preserves the submitted limit.

The proposed extension has one customer deadline and two potential execution paths. FOK means fill-or-kill.

| First turn that can consume a waiting order | Required effect |
|---|---|
| Customer deadline or disconnect cutoff reached | No trade at equality or later. Release the hold once through a committed close. |
| Fresh processing | Require a dispatch strictly after acceptance, an applied response and the same epoch. The worker can win after 15 seconds if the instruction is still waiting and live. |
| Timeout processing at or after 15 seconds | Require extended consent. Kill FOK even if customer depth would suffice. For a limit, restrict matching to eligible customer depth. Refund if the reference is absent or invalid. |
| Owner cancellation | Reject during the first three seconds and while a later request is active before the timeout. A live cancellation can win at the timeout. |
| Retry or late response | Preserve the first decision. A resting remainder can still be closed. An old callback cannot execute a terminal ticket. |

The choice of a 20-second deadline is a test fixture. It does not set a maximum for any future API. Requiring a positive reference and rounding inward are proposed policy choices. The source can leave the customer's price unchanged without a positive pool reference. The modeled fresh AMM quote is hypothetical in custody. The v9 cases restrict execution to ordinary customer liquidity.

## What was checked

The [model](TimeoutPolicy.tla) starts after funding, with a scheduled price collection and one waiting instruction. Clock values represent local seconds, with acceptance at 100, a stall at 115 and the longer deadline at 120. The 48 schedules include all six orders of fresh processing, timeout opportunity and cancellation at seconds 114, 115 and 116. These are representative times on either side of the boundary. Installed nanosecond races remain necessary.

* The SDK modules `ICClock`, `ICIngress` and `ICRules` model a fixed clock per turn, response loss, callback handling and commit or rollback. The `ICSystemTasks` timer is consumed at entry, even on a trap. The durable job survives. An early timer opportunity with no due task is a no-op. A later manual poll can retry. A KEEP through `ICManagement` and `ICInstall` restores the job and explicitly rearms its deadline.
* Rechain dispatches each recorded action to the venue and journal. Every checked prefix replays from the same funded checkpoint. The safety predicate compares each turn with a specified outcome and checks buyer and seller lots, quote balances, both fee accounts, the initial hold, remaining hold, amount returned and units spent. The five ledger counters are framed out of local trading. A successful fresh or fallback decision can occur only once.
* The four quotes represent a pool of the same beneficial owner, an AMM, an owner with a shield stamp on another market and an ordinary user. A stale AMM generation excludes that quote on fresh processing. Timeout protection is owner-wide through age 30 seconds. Skipped quotes consume visits. The separate pending tail must survive the decision.
* The [reviewed summary](summary.json) records 202 distinct states, 28 reachable witness cases and 28 deliberate faults. Each fault must violate `TimeoutPolicySafety` after initialization. Examples include silently extending v9 consent on KEEP, repricing the submitted limit, violating the owner's shield at equality, charging a skipped quote as free work, using the original hold for the repriced remainder, losing the pending tail and committing through a trap.

## Price precision

The [offline comparison](rounding.py) checks the source revision, percentage, scale and expression digests. It transcribes the original operation order with Python binary64. The proposal floors `102 × reference / 100` for the buy ceiling and takes the ceiling of `98 × reference / 100` for the sell floor. In both cases the tighter customer limit wins.

Across 1,001 E8 references from 999,999,500 through 1,000,000,500 using limits of 12 and 8, the proposed result was one tick higher in four buy cases and 986 sell cases. A higher buy ceiling can admit an extra tick of price. Neither rule may exceed the original buy cap or go below the original sell floor. Six deliberate faults were rejected. This sample gives no general discrepancy bound. A separate [Motoko replay](motoko.py) compiled and ran the original price guard and both case arms with the upstream `Fixed.mo` library under moc 1.9.0. All 2,006 original values matched the transcription, including two tighter limits and two zero marks. The [saved report](motoko.json) binds the results to the source, compiler and exact list of differences. The replay starts after user-only selection and assumes the pool exists. It checks pricing in isolation. It does not execute the full queue or a canister.

The [integer checks](bounds.py) cover positive E8 references through the largest zero-decimal Nat64 rate scaled by 100,000,000. For all positive u128 customer limits, both proposed prices obey the tighter limit and use the closest admissible tick. The two clamp numerators fit u128 in this domain. A smaller rounded buy cost cannot raise the required gross-plus-fee hold. The reserve check assumes a valid rounded cost and uses the existing 0.1% maximum fee. It omits arbitrary lot multiplication, partial fill sequences and fee changes. Six SMT obligations, six boundary witnesses, six deliberately faulty variants and 80 boundary samples passed the [saved checks](bounds.json). A price must still pass order admission, including the minimum quote amount, before a trade can execute.

## Reproduce locally

Use the repository root, pinned CLI 0.1.5, cached TLA+ tools 1.7.4 and original checkout at `/tmp/public-multidex`. The [checker](check.py) invokes `cdk-rsx model check --target ic` in fresh directories. It verifies module hashes, the toolchain, expected trace actions and a fully drained positive search.

```bash
out=$(mktemp -d)
TLC_JAR="$PWD/multidex/target/tools/tla2tools.jar" \
  python3 -B verification/timeoutpolicy/check.py "$out/timeout" --jobs 4 --check
python3 -B verification/timeoutpolicy/rounding.py
python3 -B verification/timeoutpolicy/motoko.py --check
python3 -B verification/timeoutpolicy/bounds.py --check
```

## Remaining limits

The model uses selected histories, one funded taker and at most one executable lot per decision. The FOK examples each request a single lot with adequate fresh depth. It treats quote generation, protection stamps, funding and owner resolution as inputs. It does not implement a pool, ownership lookup, AMM curve, full price quorum, oracle call transport, shield creation and clearing, arbitrary scan continuation, sweep fee roles or subsequent fills of a resting remainder. Its fixed fee arithmetic uses amounts for which the percentage fees have exact integer values. It cannot establish timer fairness, execution latency, Rust equivalence or production readiness. See the [remaining source fixtures and installed checks](../orderhandles/TIMEOUT.md) and [coverage register](../../PARITY.md).
