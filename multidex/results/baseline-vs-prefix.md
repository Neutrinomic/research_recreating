# Committing only occupied rows

The candidate saved **73,678 exchange cycles per order update (0.71%)** in
each of three paired local trials. It copies occupied user, transfer and order
rows and newly appended fills when committing. Preparation still evaluates
a private copy of the full state. The [measurements](baseline-vs-prefix.json)
identify the two installed Wasm images, manifests, workload and profiler.

| Twelve funded principals, six outstanding orders | Full copy | Occupied rows |
|---|---:|---:|
| Confirmed order updates / economic fills | 288 / 144 | 288 / 144 |
| Exchange cycles per update | 10,383,470 | 10,309,792 |
| Pooled updates/s | 293.06 | 320.25 |
| Pooled fills/s | 146.53 | 160.12 |
| p50 / p95 per order, ms | 15.43 / 20.45 | 13.99 / 19.82 |
| First crossing, charged instructions | 1,782,371 | 1,739,653 |
| Eighth-wave crossing, charged instructions | 2,109,422 | 2,078,800 |
| One update crossing 30 makers, charged instructions | 2,245,353 | 2,222,379 |

All timed orders drained in one PocketIC tick per burst with zero refusals
or timeouts. Outside timing, every installation refused five conflicting
orders sharing one key and six orders at capacity. The scenario checked tied-price FIFO
by committed order ID, 78 paired fills, cancellation and replay at capacity,
all five ledger reserves, and one confirmed withdrawal despite replay.

The pooled host rate rose 9.28%. Trial ranges overlapped (275–330 and
288–364 updates/s), and the third pair's p95 rose from 19.88 to 20.16 ms.
The small sample does not establish a sustained throughput gain. These short
local runs reach 128 lifetime order records and cannot show mainnet capacity.

Separate single-request profiles showed zero sends on sampled spot updates,
cancellation and payout replay. Each successful payment had one ledger send
and one timer dispatch. Page charges were unchanged, including 1,840,000
instructions for the late crossing. Execution charges reconciled without
dropped executions. Stack and module origin details were truncated.

## Reproduce

Use the [local workload prerequisites](../exchange/measurement/README.md)
and the two prepared manifests with the recorded hashes. Run from
`exchange/`. Each run writes an SDK receipt and `load.json` in a fresh directory.

```bash
set -euo pipefail
export POCKET_IC_BIN="$(command -v pocket-ic)"
for variant in baseline prefix prefix baseline baseline prefix; do
  dir=$(mktemp -d "$PWD/target/$variant-XXXXXX")
  MDX_OUTPUT="$dir" MDX_SEATS=12 MDX_WIDTH=6 MDX_PROFILE=0 \
    cdk-rsx test --artifact "artifacts/$variant/exchange.manifest.json" \
      --scenario test/load.mjs --output "$dir/test.json"
done
for variant in baseline prefix; do
  dir=$(mktemp -d "$PWD/target/profile-$variant-XXXXXX")
  MDX_OUTPUT="$dir" MDX_SEATS=12 MDX_WIDTH=1 MDX_PROFILE=1 \
    cdk-rsx test --artifact "artifacts/$variant/exchange.manifest.json" \
      --scenario test/load.mjs --output "$dir/test.json"
done
```

For each variant sum ordinary `results.total.ms` and divide completed counts
by elapsed seconds. Take nearest ranks of the pooled `results.stream` reply
times. Divide total `results.cycleDelta` by 288. Use only traced runs for
instruction costs. Payment totals include callbacks and timers and exclude
status queries, ledger execution and prior approval.
