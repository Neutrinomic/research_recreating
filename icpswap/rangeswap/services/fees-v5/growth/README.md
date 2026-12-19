# J19 manual fee operations under growth

[Paired measurements](results.json) · [32-pool comparison](compare.html) · [Replay](replay.sh)

These PocketIC runs use the prepared V4 and V5 receiver images, the C14 pool, V5 registry and an ICRC fixture ledger. Each fresh application pays for 32 pools. The first active pool tests the common short listing. The 32nd triggers pagination and revision checks. Automatic scheduling stays off. The simulated clock advances by less than one second in each run, so the receiver's minute timer is outside these windows. The separate wake experiment measures that timer.

Each sync measures `start(false)` through the reply to `advance()`, which discovers the active routes. We verify the pool IDs, token order, fee tiers, listing count, readiness and token count. The controller then cancels before the claim phase. This isolates discovery. For the burst, four different controllers submit `start(false)` against the same receiver before a reply is read. Exactly one start succeeds. One `advance()` completes that refresh. Each payment measures `transfer_all` through `advance()`. The treasury sends 12 atoms gross, the receiver gets 10 and pays 8 net to governance. We verify block 10, both balances and rejection of the original request on replay. The receiver ends idle with no active command or lease.

## Local measurements

V5 spent **3,710 more receiver cycles** on a one-pool refresh (+0.016%) and **84,314 fewer** at 32 pools (−0.14%). The payout cost 3,566 fewer cycles. The receiver heap stayed at 31,522,816 bytes with zero stable bytes in the measured runs. No measured operation timed out. Both sizes had three refusals per four-controller wave and zero unresolved starts after cancellation.

| Operation | Samples per image | V4 cycles | V5 cycles | V5 change | V4 p50 / p95 ms | V5 p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Refresh one listing | 20 | 23,481,478 | 23,485,188 | +3,710 | 22.27 / 59.64 | 18.05 / 24.02 |
| Refresh 32 listings | 20 | 59,465,486 | 59,381,172 | -84,314 | 29.01 / 40.70 | 30.66 / 39.69 |
| Four starts, one listing | 10 | 46,925,368 | 46,929,114 | +3,746 | 38.19 / 108.98 | 29.82 / 69.50 |
| Four starts, 32 listings | 10 | 82,909,376 | 82,825,098 | -84,278 | 57.98 / 124.49 | 55.46 / 58.34 |
| Governance payout at 32 | 2 | 37,977,920 | 37,974,354 | -3,566 | 20.17 / 66.86 | 22.22 / 22.75 |

| Traced window | Receiver executions | V4 instructions | V5 instructions | V5 page charges in instructions |
| --- | ---: | ---: | ---: | ---: |
| Refresh one listing | 3 | 2,539,739 | 2,541,594 | 2,400,000 |
| Refresh 32 listings | 7 | 6,781,243 | 6,739,086 | 4,640,000 |
| Governance payout at 32 | 5 | 4,365,460 | 4,363,677 | 3,760,000 |

A 32-pool refresh used two updates and five reply callbacks on both receivers. The V5 start and advance updates cost 1,857 more instructions combined. The five callbacks together cost 44,014 fewer. The page charges were unchanged at 4,640,000 instructions. That accounts for the observed 42,157-instruction reduction in this sample. The profiles establish where the difference occurred. They do not identify a source-level cause.

The table uses two ordinary runs per image with tracing off. Numbers in the burst rows count complete waves, including the three refusals. Each image also saw two first refreshes per size immediately after growth. See `expanded1` and `expanded32` in the measurements. The elapsed time includes local HTTP, Wire encoding and decoding, replica ticks and callback completion. Route verification queries, the cancellation, setup and subsequent replay are outside timing. Latencies use nearest ranks. Completed operations per second in the JSON use the sum of those measured windows. The small number of payment samples makes their p95 the maximum of two observations. Every measured operation completed within the local runner timeout. Tests fail on an unfinished operation.

The cycle debit is the difference of two receiver balance reads. Registry, pool and ledger costs are excluded. Both ordinary runs and the matching instruction captures agreed on each debit. The standalone traces include every replicated receiver execution in the measured window, including replies, with no queries, dropped executions or missing instruction details. We clear the local trace between tasks. Charge totals after refunds match the measured debits. Traces were taken in separate fresh installs with origin ranges raised to 1,048,576 and trace storage to 512 MiB. The profiler's default origin limit omitted source ranges in a pilot. Those early captures are excluded.

This is a repeated functional cost check at two populations. Shared-host timing and an idle local replica cannot establish production latency, throughput or capacity. The 128-pool maximum, long-running memory growth and the cost of the full fee pipeline are outside this comparison.

## Recheck locally

Review [the launcher](run.mjs), [market assertions](market.mjs), [reader](check.py) and [controls](controls.py) before use. From this directory use the pinned local CLI 0.1.5, PocketIC profiler, Node 24, Python 3.11+, test dependencies, generated clients and prepared Wasm images. No package install, build or remote host is used. PocketIC binds to loopback. Reports, summaries and compressed traces live under [the saved run](../target/growth-1B8uw5r6/). The first three commands only check saved evidence. The final command creates six new PocketIC instances sequentially under a fresh directory, reproduces the checks and creates a separate interactive comparison. Allow several GiB of RAM while decoding detailed captures. Repeated timings and trace IDs may vary.

```sh
sha256sum --check --strict --quiet evidence.sha256
python3 -I -B check.py ../target/growth-1B8uw5r6 | cmp - results.json
python3 -I -B controls.py ../target/growth-1B8uw5r6
bash replay.sh
```
