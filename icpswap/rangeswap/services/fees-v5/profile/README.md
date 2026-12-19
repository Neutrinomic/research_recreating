# J19 receiver timer profiles

A local PocketIC 16.1.0 capture of [V4](../../fees-v4/README.md) and [V5](../src/wake.rs) used the exact installed Wasms and generated Wire clients. [Image hashes](images.json) identify both binaries, manifests, descriptors, codecs and runtimes. [Run evidence](evidence.json) covers two fresh installations for each of four windows per image. All repeated timer and query counts, instruction charges and cycle debits matched within each window.

With collection disabled or waiting for the next daily eligibility check, V5 executed **zero replicated turns** during the measured minute. V4 executed three. The first eligible check in V5 cost an additional 1,662 instructions (0.085%) and 3,324 cycles (0.017%) on a fresh receiver.

| One minute | V4 replicated instructions | V5 replicated instructions | V4 timer cycles | V5 timer cycles |
| --- | ---: | ---: | ---: | ---: |
| Collection disabled | 1,966,115 | 0 | 19,254,230 | 0 |
| First eligible check | 1,966,244 | 1,967,906 | 19,254,488 | 19,257,812 |
| Waiting after first check | 1,962,984 | 0 | 19,247,968 | 0 |
| Automatic enabled, dispatch paused | 0 | 0 | 0 | 0 |

Each recorded wake ran the global timer, an RSX `timer_executor` self-call and the reply callback. The [disabled comparison](disabled.html) and [first eligible comparison](first.html) include an extra `route_cursor` query at the end of each trace to verify recording even when no replicated code ran. The table excludes that query. Its instruction cost was 325,440 on both images. The V4 disabled timer spent 1,920,000 of 1,966,115 instructions on page access and dirtying. The charge rule in this local profiler assigns 80,000 instructions per charged event. Both images retained 481 heap pages of 64 KiB each and used zero stable pages across the recorded turns.

The [scenario](minute.mjs) configures three local identities and zero routes. Each independent trace captures a 60,001 ms advance plus 24 ticks. The extra millisecond covers the clock's sub-millisecond installation offset. `first` runs the first automatic check with no pool to collect from. `waiting` measures the minute immediately following that check. `paused` suspends dispatch after enabling automatic collection. Each run verifies phase zero, no new commands, the expected eligibility timestamp and drained timer and call callbacks. Both versions recorded one eligibility check in `first` and zero additional checks in the other windows.

The verifier reconciles the receiver's cycle balance to the profiler's debits, prepayments and refunds before excluding storage. The waiting windows also debited 2,373,466 and 2,373,548 storage cycles on V4 and V5 respectively. No other window debited storage. A zero timer charge in this experiment leaves ongoing memory costs outside the timer comparison. The first-eligible trace can differ slightly from a measurement after several earlier controller operations. The [ordinary run](../test/wake-cost.mjs) enables collection after probing a disabled receiver. These instruction traces do not measure throughput, user latency, completed fee payments, upstream Motoko cost or live network behavior.

## Check the records locally

Inspect [the driver](capture.py), scenario and [verifier](verify.py). Run from `services/fees-v5`. The first command checks the saved reports, raw trace hashes, charge and page totals, execution sequence, complete coverage and two runs per version. It also checks that changing any one of seven fields or observations invalidates an eligible trace.

```sh
python3 -I -B profile/verify.py
```

To repeat locally, retain the pinned artifacts and installed test packages. Use Python 3.11+, Node 24, the local RSX profiler and CLI 0.1.5 identified by the driver's hashes. The driver starts and stops its own loopback-only PocketIC through `cdk-rsx test`. It writes one fresh run directory per command. Set `V4_RUN` and `V5_RUN` to the two printed paths before the final command. The verifier compares observations, allowing fresh server generation IDs.

```sh
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
python3 -I -B profile/capture.py v4
python3 -I -B profile/capture.py v5
python3 -I -B profile/verify.py --pair "$V4_RUN" "$V5_RUN"
```

For the snapshots the same CLI read the saved captures. This creates a separate offline view without a running server.

```sh
cdk-rsx profile view "$V5_RUN/disabled/trace.json.gz" \
  --baseline "$V4_RUN/disabled/trace.json.gz" \
  --tab compare --output "$V5_RUN/disabled.html"
```
