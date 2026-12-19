# P-01 through P-04 local price collection

[Prices.tla](Prices.tla) checks the authenticated collection and publication rules in the [local price contract](CONTRACT.md). The reference mark is informational. A publication, epoch rotation, timeout or query must preserve customer balances, reservations, spending authority, trades, economic history and pending work. Each transition checks that frame and zero outbound calls.

## What the model checks

* Only the controller configures or starts a collection. The nine identities are distinct and exclude anonymous, management, controller and exchange principals. Eight own primary slots. The ninth is reserved for anchors. An exact replay is harmless. A changed repeat cannot replace the first reading or its arrival time. Rotating the epoch clears the price state. An old reply cannot enter the new round even with the same ID and source.
* Four markets maintain consecutive round IDs per epoch. Dispatches are at least one second apart within each market, with at most two rounds open per market. Five qualifying survivors close early. Eight replies seal the decision even when some failed. Three survivors of acceptable quality suffice at completion or timeout in these primary-only fixtures.
* Each positive reading gets the exchange arrival time. The observation is the earliest positive arrival in the decision, including any reading subsequently trimmed. A failed reply counts toward completion and contributes no observation. If none qualify, the observation is the close time. Dispatch, observation and application are recorded independently. Both dispatch and observation must strictly advance past a standing publication.
* Public queries leave pending rounds untouched. Anyone may explicitly finish a due round. A trap in an ingress update rolls the proposal back. A trapped timer execution consumes the IC timer and leaves the price state unchanged. A subsequent public finish can recover a due round.

| Elapsed from dispatch | Checked outcome |
|---|---|
| Under 8 seconds | Collect until quorum or all eight replies. Refuse an early finish. |
| 8 through 15 seconds | Close from the prior readings before handling a new arrival. A third positive at exactly 8 seconds cannot rescue a weak decision. |
| 16 seconds or more | Abandon an open round without publication. |
| Before 120 seconds | A new slot on a closed round may add diagnostics. The decision mask and mark stay fixed. |
| At 120 seconds | Neither sample reads nor report or dispatch replays can revive the row. |

## Bounded evidence

The search includes 21 directed histories and all 252 interleavings of two five-report rounds with the order within each round fixed. Two messages share each exchange second. A separate calculation uses only the input order to predict which round closes first, each oldest observation and whether the second completion may publish. It checks both outcomes when newer dispatch and newer observation disagree.

The newer round finishes first in 126 schedules and is then the only publication. When the older round finishes first, the newer mark can follow only if the older round received both reports in the first second. That requires the first two arrivals to belong to round 1 and the last to round 2. Choosing the other three round 1 arrivals among seven positions gives 35 schedules with two publications. In the remaining 91 only round 1 publishes.

ICIngress and ICClock supply message entry and local time. ICRules commits or rolls back the standalone Store proposal. ICQuery supplies an ordinary query snapshot. ICSystemTasks models eligibility, timer consumption and completion for one local Reactor maintenance driver. The driver visits at most eight active IDs and rearms for the next deadline. Execution can be delayed. No scheduler fairness, maximum delivery latency or automatic recovery after a trapped timer is assumed. The design has no peer route or Rechain dispatch for price data.

The model uses whole seconds and logical rows with retention checks. It does not exercise physical ring wraparound or the Rust scheduler. Source classifications stand in for the [numeric policy](math/). Exact prices, jump confirmation, fallback anchors, source independence, real-world price accuracy, staged orders and equivalence to installed Wasm require separate evidence. All identities and inputs are local fixtures.

## Reproduce locally

Use CDK RSX 0.1.5, Java and the pinned TLA+ tools 1.7.4 JAR. The default JAR is `multidex/target/tools/tla2tools.jar`. Set `TLC_JAR` to an equivalent local copy if needed. Run from the workspace root.

```sh
out=$(mktemp -d)
python3 -B verification/prices/check.py "$out/prices" --check --jobs 2
```

[The checker](check.py) verifies the IC target, SDK module digests, complete search, actual witness traces and an invariant violation for each deliberately changed rule. The [reviewed summary](summary.json) records 1,145 distinct states, 23 reachable witnesses and 27 detected faults. The fresh output directory retains all TLC logs and configurations.

## Alarm abstraction

The modeled alarm is the next required deadline. The [Reactor driver](../../exchange/src/prices/timer.rs) may also receive a previously scheduled, earlier wake after a decision or rotation. It rechecks current state before doing work. Empty call sets describe business calls. The [installed cost scenario](../price-cost.mjs) measures the additional IC timer self-dispatch and callback. These checks do not establish equality of every timer or system call between the model and the installed image.
