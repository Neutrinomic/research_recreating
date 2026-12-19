# V6 governance log reads on local PocketIC

Use **eight entries per page** for a review of 16 recent events. At a depth of 144 recorded actions, two pages returned 2,711 Wire bytes and consumed 6,528,034 query instructions. Sixteen one-entry pages returned 4,685 bytes and consumed 19,503,092 instructions for the same verified review. The [reader](../review/reader.mjs) already defaults to eight.

The [recorded results](evidence.json) combine two ordinary runs. Each cell below shows the p50 and p95 in milliseconds from starting `reviewLog` to its resolved view. A single-reader cell contains 48 completed reviews. A four-reader cell contains 64 reviews in 16 simultaneous waves of four. Timing includes query encoding, loopback transport, decoding, signer checks and review validation. It excludes fixture writes and post-run equality assertions.

| Records | Page size | Single reader | Four readers | Replies per review in bytes | Query instructions per review |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 16 | 1 | 11.284 / 17.446 | 25.658 / 36.980 | 4,072 | 15,296,714 |
| 16 | 8 | 1.643 / 2.615 | 4.726 / 16.820 | 2,126 | 5,694,686 |
| 32 | 1 | 8.657 / 11.827 | 22.548 / 34.443 | 4,626 | 16,842,662 |
| 32 | 8 | 1.522 / 3.989 | 7.437 / 22.839 | 2,680 | 6,116,368 |
| 144 | 1 | 8.683 / 14.163 | 21.926 / 34.110 | 4,685 | 19,503,092 |
| 144 | 8 | 1.431 / 2.162 | 6.814 / 21.828 | 2,711 | 6,528,034 |
| 160 | 1 | 7.472 / 9.377 | 22.258 / 45.135 | 4,713 | 19,494,760 |
| 160 | 8 | 1.225 / 1.951 | 11.291 / 24.503 | 2,739 | 6,519,702 |

All 896 ordinary reviews completed, with 8,064 successful page replies and no client-visible refusal, timeout or outstanding review. Ordinary windows were untraced. They used repeated warm requests against a fixed revision, which may reuse cached responses. The default local driver retried 373 HTTP 409 responses during four-reader waves. PocketIC serializes requests by default. Busy retries affect observed tail latency. At depth 144 the measured rates at page sizes 1 and 8 were 104.35 and 659.84 reviews/s for one reader, 136.35 and 245.48 reviews/s at width four. Rates divide completions by summed wave durations. Percentiles use nearest ranks. These local rates do not estimate live capacity or fees.

## What was checked

- The [scenario](manager.mjs) installs the [pinned image](inputs.json) and uses the existing registry wallet fixture and local ledgers. Depth 16 covers mixed administrative, payment, refusal and passcode events. The fixture grows to depth 144 through 64 issue and return pairs. To compare a fixed event mix across 128 added records, use depths 32 and 160. Both suffixes contain eight pairs. The eight-entry query instruction total rose by 403,334 (6.6%), including 320,000 more page-charge instructions.
- Each limit reads the same 16 entries at the same revision. The scenario rejects an owner and stale cursors outside measured waves, verifies every returned review against a four-entry reference, and checks the registry revision, owner balance and ledger balance after reading. It alternates which page limit starts a wave pair. The verifier checks matching history tips, sample counts, observed Wire lengths, installation hashes and cycle balances.
- The [depth 144 instruction view](queries.html) ranks all 18 executions by cost. The two highest costs correspond to eight-entry pages. The raw trace contains 16 one-entry queries followed by two eight-entry queries. The standalone viewer uses the saved summary because the decompressed trace exceeds the CLI's 256 MiB display limit. The other depths used independent fresh installations. An initial probe with an eight-entry reference skipped the two identical measured executions. The final reference uses a distinct limit of four. All 72 expected nonreplicated calls appear across the four final traces. Instruction and page totals are complete. Per-stack detail reached the profiler's limit, so no attribution to individual Rust functions is claimed. The registry stayed at 481 heap pages of 64 KiB with zero stable pages across these turns. Its measured cycle balance stayed unchanged throughout each read window.

## Recheck locally

Review [the driver](measure.py), scenario and [verifier](verify.py). From `services/registry-v6` with Python 3.11+, Node 24, RSX CLI 0.1.5, the local PocketIC 16.1.0 profiler and existing dependencies, verify the saved runs or repeat the ordinary experiment. All output stays in fresh directories under `profile`.

```sh
python3 -I -B profile/verify.py
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
python3 -I -B profile/measure.py
python3 -I -B profile/measure.py
```

Set `A` and `B` to the two printed run directories. The instruction captures are optional and can use several GiB of RAM while exporting. Set `D16`, `D32`, `D144` and `D160` to the corresponding printed directories for the final command.

```sh
python3 -I -B profile/verify.py --run "$A" "$B"
for depth in 16 32 144 160; do
  python3 -I -B profile/measure.py --depth "$depth"
done
python3 -I -B profile/verify.py --run "$A" "$B" --traces "$D16" "$D32" "$D144" "$D160"
```
