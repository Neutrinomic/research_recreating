# P-02 and P-04 · Which observation can move a mark?

[Breaker.tla](Breaker.tla) checks one market after an authenticated collection has reached a decision. A customer looking at an accepted mark needs its observation time, the dispatch time that can release a staged order, and the time the exchange applied it. The model tracks all three, the pending jump and a divergence warning. It uses the [price policy](../../MULTIDEX.md#53-time-fallback-and-settlement) and [acceptance cases](../../MULTIDEX.md#55-acceptance-checks) from the local exchange design. The pinned reference is public-multidex `087d668`, `src/backend/main.mo` lines 20434–20515 and 20667–20798.

## Decision

1. Require both the fetch dispatch and the primary observation to advance their respective clocks on the accepted mark. Equality fails. Apply this test even when the primary fails quality. A dispatch can precede the previous application if both tests pass.
2. Use a good primary. Only a failed quality check permits a positive fallback anchor. Take the earlier of the anchor's receipt and pricing minute, using receipt when the minute is unknown. That effective observation must be newer than the mark and at most 180 seconds old at decision time.
3. While a jump is pending, reject any candidate observed at or before the latest observation considered for that jump. This also protects against a stale candidate clearing the jump by falling inside the normal band.
4. When a good primary and a fresh anchor are available, calculate the absolute gap relative to the anchor in basis points, rounding up. A value above 300 raises a warning even for a pending jump. An eligible in-band comparison clears it. Without a fresh comparison the previous warning stays. The warning alone never prevents publication.
5. Accept the first price or a move of at most 250 bps from the current mark. Clear the pending jump on acceptance. Hold a larger move. A confirming observation must be within 50 bps of the pending price and 30 through 300 seconds after the first observation. Publish the confirming price and observation. An early match advances only the latest observation. A larger difference replaces the candidate and preserves the first clock while the move stays on the same side of the mark. A direction change or a gap over 300 seconds restarts both clocks.

The exchange adds two guards to the reference. The dispatch must advance, and repeating a cached observation cannot clear, replace or confirm a pending price. In `tests/test_oracle_time_bases.sh` section 3 the reference confirms a same-direction replacement by using the very same anchor again. The local rule requires newer evidence and still preserves the first observation of the move.

## Traces

The model uses whole seconds and integer thousandths of USD. The largest price in these fixtures is 106.100. Even a difference measured from zero times 10,000 fits a signed 32-bit TLC integer. A zero primary encodes a failed quality gate. The cases start at a 100 mark observed at 60, dispatched at 59 and applied at 61, except for the first-price case.

| History | Observations and expected result |
|---|---|
| Jump | 103 at 120 pends. A repeat at 149 leaves the first clock at 120. At 150 a fresh 103.100 confirms. A sample observed at 149 still waits when it arrives at 154. |
| Replacement | 103 at 120 pends. A fallback of 106 observed at 180 replaces the proposal and preserves 120. Reusing the 180 observation fails. A new 106.100 at 191 confirms. |
| Reversal | 103 at 120, then 97 at 180. A repeat at 209 waits. 96.900 at 210 confirms. |
| Overlap | After dispatch 62, observation 66 and application 68, reject dispatch 63 with observation 65 and dispatch 61 with observation 68. Dispatch 67 with observation 69 may apply at 71. |
| Fallback | Anchor 101 priced at 120 and received at 130. Weak primary dispatched at 131 and observed at 132. Applying at 139 stores observation 120 and dispatch 131. Separate runs at 300 and 301 distinguish 180 from 181 seconds of age. |
| Warning | With anchor 100, a primary of 103 yields 300 bps. At 103.001 the warning is 301 bps. Both await confirmation. |
| Trap | A trap on the confirming turn at 150 preserves the proposal and entire Rechain image. A fresh observation at 151 applies once. |

An independent table adds 70 two-step histories. Both primary and fallback candidates follow a pending 103. Prices of 96, 97.500, 102.500, 102.501, 103, 103.515 and 103.516 cross the normal and confirmation bands. Each runs at 1, 29, 30, 300 and 301 seconds from first sighting. The expected images use these literal boundaries independently of the decision formulas.

## Local verification

From the repository root with CDK RSX 0.1.5, Java and the pinned TLA+ tools 1.7.4 JAR, run

```sh
out=$(mktemp -d)
python3 -B verification/breaker/check.py "$out/breaker" --check
```

[check.py](check.py) defaults to `multidex/target/tools/tla2tools.jar` and accepts `TLC_JAR`. It verifies target and module digests, the complete TLC search, each witness path and deliberate counterexamples against `BreakerSafety`. The [reviewed summary](summary.json) covers 95 histories, 288 distinct states, 28 reachable witnesses and 30 detected faults. The faults change timing, clock selection, jump rules, warning rounding, fallback eligibility and rollback.

Each modeled turn advances the local SDK ICClock, stages one Rechain dispatch and commits through ICRules. Every prefix must match its expected image, including source, times, pending state and warning. Replaying modeled actions must reconstruct that image. A trapped turn leaves time advanced and the journal unchanged.

The model uses its own Rechain history to check replay of these decisions. The [exchange price owner](../prices/CONTRACT.md) uses local Store updates and keeps the trading journal untouched. The [native tests](../../exchange/src/prices/breaker/tests.rs) reproduce the 70 boundary combinations and exercise one-atom and one-nanosecond changes against the Rust decision function.

This is a bounded safety check with at most four turns per history. It assumes the primary quality verdict and supplied observation timestamps. Collection, scheduler behavior, authentication, epoch identity, full-width E8 arithmetic, browser warnings and economic actions are outside this model. It establishes neither eventual publication nor equivalence to installed Wasm. USD observations alone cannot establish the executable ckUSDC price.
