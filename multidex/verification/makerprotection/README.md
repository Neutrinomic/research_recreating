# T-03 maker protection and ownership

**Bounded design only.** This [model](MakerProtection.tla) checks selected rules from [public-multidex at 087d668b](https://github.com/dfinity/public-multidex/tree/087d668bfece20ccdc0646e284c55848b8d407ec). It adds no privilege, pool principal or liquidity to the funded exchange. Keep [T-03](../orderhandles/TIMEOUT.md) partial. The [custody contract](../../MULTIDEX.md#wait-for-a-later-price-round) retains its separate customer consent and equal priority rules.

A wallet A has a resting ask and owns two pools P and Q. If P submits a buy against A's ordinary ask, the matcher cancels that ask, records a notice and continues to an unrelated seller C. If A is repricing and the ask is protected, the buy still reaches C, but A's ask survives. Neither case creates a self-fill. A's protected wallet also cannot hide an ask resting in P. Those distinctions are observable in the maker's remaining reservation, notice and fee count.

## Rules under test

| Decision | Expected outcome |
|---|---|
| Stage a funded wallet limit | Only a qualifying L4 repricing writes the current market stamp and the wallet-wide stamp. A post-only limit can qualify. A market order, pool order, unfunded request, absent mark or empty book cannot arm protection. |
| Land, kill or cancel a staged intent | Landing clears the two relevant stamps at or before submission, including equality, and preserves newer ones. Kill and cancellation clear those two stamps even if a newer intent remains. An earlier stamp never reappears. A market kill by A clears A's stamps. A pool kill by P leaves them unchanged. |
| Fresh single-market release | The price request must have been dispatched strictly after the buyer submitted. Skip a current L4 wallet's maker quote if the same market's stamp is strictly newer than dispatch and no more than 30 seconds old. A fresh AMM quote can trade. |
| User-only release | At 15 seconds or later skip the AMM and check the raw wallet's global stamp, including a repricing on a different market. Delayed processing exercises the 30-second boundary and one nanosecond later. A timeout kills fill-or-kill (FOK) even with enough customer depth. |
| Walk the asks | Every visited quote consumes a visit. Check protection and expiry before self-trade prevention. A failed fresh FOK preserves both makers. A successful order encountering its own eligible maker returns the hold to that exact wallet or pool, records one notice and continues. |
| Cancel through a pool | Verify caller authority over the named pool and the exact pool on the resolved ticket. Staged handle 7 resolves to public ID 17. A sibling pool, a foreign caller, an unknown ID or a second cancellation cannot release the hold. |

The source separates [stamp scope and lifetime](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L1511-L1579) from [beneficial ownership](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L11435-L11440). See also the [matching order](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/lib/MatchingEngine.mo#L930-L957), [timeout worker](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L4310-L4364) and [pool cancellation](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L15590-L15646).

## Why rounding changes eligibility

The [original book](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/lib/OrderBook.mo#L174-L189) rounds each remaining bid value **up**. Add the value of the **sum** of remaining ask quantities at the mark, rounded down once. Round the new limit value down. It must reach 20% of positive resting exposure. The ceiling of price deviation in basis points must be at most 200.

The TLC fixtures divide quantity times price by 100. At mark 100, bids of one unit each at 49 contribute two units. Asks totaling 99 contribute another 99. A new limit worth 20 fails since five times 20 is less than 101. Combining the bids before rounding would admit it. At mark 101, two asks of 50 units each contribute 101. Rounding them separately would give 100. A new limit for 20 at 101 contributes 20, so rounding that limit up would also change the result.

The [separate Motoko replay](../shieldreference/replay.json) includes `native-admits` and `native-denies`. For source parity, preserve eight-decimal reference values for this eligibility calculation. The native-base conversion is quantity in base atoms times E8 price divided by ten to the base asset's decimal count, with the rounding above. Rounding exposure directly into six-decimal ckUSDC can change either decision at the threshold. Transfers and actual settlement remain in native ledger units.

## Evidence and bounds

The [reviewed summary](summary.json) covers 55 selected schedules and 177 distinct states. The [runner](check.py) requires a drained safety search, 25 reachable witness traces and 37 deliberate faults that violate `MakerProtectionSafety` after initialization. For each fault it records the first counterexample's schedule and step. Examples include arming on an underfunded request, erasing a newer stamp on landing, treating a wallet shield as inherited by a pool, cancelling a shielded self-maker, charging a self-cross, changing the wrong pool's hold and committing through a trap.

ICClock holds time constant inside each turn. The ranks compress unobserved gaps and retain the selected second boundaries and adjacent nanoseconds. ICIngress models lost reply data. ICRules handles application rollback and fresh callback traps. ICSystemTasks consumes a due timer at entry. After a timer trap a second timer opportunity alone does nothing, and a later poll can recover. Rechain records the venue and journal together. Every checked prefix must replay from its initial checkpoint. The five ledger counters are outside the write set throughout.

Each schedule begins with one waiting buyer. The fixture includes two markets for stamps, at most two staged maker intents, one candidate wallet at L4, two ordered one-lot asks and up to five turns. The exposure snapshot represents the maker's whole qualifying book separately from the two lots observed by the matcher. The model tracks sale, hold and return by raw account, visit counts, fee-bearing fills and notices. It does not calculate fee amounts, token balances or borrowing. Level, mark, funding, pool membership, dispatch and intent outcomes are inputs. It omits scorecard accrual, oracle transport, full queue selection, order cap eviction, the AMM curve, sweep role changes, cross-swaps, cancellation during a live fetch, upgrade conversion and scheduler fairness. The [stall model](../stallpolicy/README.md) separately covers customer deadlines, publication and servicing order. These histories cannot establish Rust equivalence, production readiness or coverage of every interleaving.

## Reproduce locally

From the repository root with cdk-rsx CLI 0.1.5 and cached TLA+ tools 1.7.4, use a fresh output directory. The checker verifies the CLI version, loaded SDK module digests, model, configurations, traces and reviewed result. It needs no ledger or network.

```bash
out=$(mktemp -d)
TLC_JAR="$PWD/multidex/target/tools/tla2tools.jar" \
  python3 -B verification/makerprotection/check.py "$out/makerprotection" --jobs 4 --check
```
