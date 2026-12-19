# Anchor observation time

[AnchorClock.tla](AnchorClock.tla) checks whether an authorized local anchor report can advance the last usable observation. A later receipt of the same pricing minute must not make old evidence appear fresher. This matters when an adapter supplies a minute ahead of the exchange clock. Clamping to receipt time alone would allow repeated reports of that minute to advance the observation.

The model tracks two values per market and epoch. The first is the accepted observation time. For a known pricing minute use the earlier of the minute and receipt. When the minute is unknown, use receipt. The second value is the latest accepted nonzero pricing minute. A usable observation must advance the first value strictly. A known minute must also advance the second. An unknown minute leaves the second value intact. A failed rate or trapped update changes neither value.

## Checked examples

Every history starts with a usable report for second 180 received at second 120. The stored observation is 120 and the stored pricing minute is 180. All times are exchange-local seconds.

| History | Later receipts | Expected result |
|---|---|---|
| Repeat | The same minute arrives at 151 and 181 | Observation stays at 120 both before and after the clock reaches the minute. |
| Unknown | Unknown minute at 143, then minute 180 at 176 | Observation advances to 143. Minute 180 remains consumed. |
| Rollback | Minute 240 traps at 200 and succeeds at 201 | The trap preserves both values. The retry stores observation 201 and minute 240. |
| Next | Minute 240 fails at 194 and succeeds at 250 | Failure leaves minute 240 available. Success stores observation 240, independent of the later receipt. |

The five controls deliberately allow repeated minutes, erase the known minute, accept a failed rate, commit through a trap or always use receipt time. Each must violate `AnchorClockSafety` after at least one IC update.

The bounded model assumes one market, one epoch and authorized submissions in sequence. It treats rate validity as an input. [Price collection](../prices/README.md) and [numeric policy](../prices/math/README.md) have separate checks. This model does not establish source accuracy, monotonicity of the source clock, full timestamp validation or equivalence to installed Wasm.

## Reproduce locally

Use CDK RSX 0.1.5, Java and the pinned TLA+ tools 1.7.4 JAR. The checker uses `multidex/target/tools/tla2tools.jar` or the local copy supplied as `TLC_JAR`. From the workspace root run

```sh
out=$(mktemp -d)
python3 -B verification/anchorclock/check.py "$out/anchorclock" --check --jobs 2
```

[The runner](check.py) verifies the IC target, ICClock, ICIngress and ICRules digests, the complete search, every witness and every deliberate fault. The [reviewed summary](summary.json) records 16 distinct states, four reachable witnesses and five detected faults. The output directory retains all TLC configurations and logs.
