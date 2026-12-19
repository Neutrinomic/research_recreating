# J17 owner activity on PocketIC

Use `owner_activity` when a wallet needs balances, pending funding and recent transfers together. For this 32-row example a full page took 25.52% fewer instructions than three C13 queries and 49.03% fewer than five. For an ordinary history export alone, `operation_page` is cheaper. On C14 the older endpoint itself used 0.94% more instructions than on C13 and returned identical bytes.

The [results](results.json) come from two fresh local instances per build, all with the same ordinary history. Each repetition produced the same measurements. No query cycle debits were supplied by the profiler. **These are instructions and encoded bytes. They do not measure mainnet fees, latency or throughput.**

| Read | Calls | Request bytes | Reply bytes | Bytes combined | Instructions | Pages accessed |
|---|---:|---:|---:|---:|---:|---:|
| C13 history | 1 | 3 | 1,813 | 1,816 | 1,604,689 | 11 |
| C13 history, balances and capacity | 3 | 5 | 1,842 | 1,847 | 2,584,153 | 23 |
| C13 previous three plus metadata and pool terms | 5 | 7 | 1,994 | 2,001 | 3,775,971 | 37 |
| C14 history | 1 | 3 | 1,813 | 1,816 | 1,619,844 | 11 |
| C14 full activity | 1 | 4 | 1,873 | 1,877 | 1,924,683 | 15 |
| C14 pending only | 1 | 4 | 241 | 245 | 1,007,340 | 11 |

The new full page adds 61 bytes and 19.94% instructions over C13 history alone. Four more page accesses account for 320,000 of the 319,994 extra instructions in this profile. Compared with three reads, it adds 30 bytes. Compared with five reads, it saves 124 bytes. Pending-only examines the same 32 slots and returns two. With more pending rows its reply can be much larger.

Each query ran once per fresh instance. Totals sum per-call page accesses, including repeat visits across calls. Instruction totals include the profiler’s page charges. Request and reply sizes are observed RSX payloads encoded and checked with each build’s own generated codecs. They exclude transport, signatures, method names and envelopes. No timing or billing model is assumed.

## What the wallet received

The registry activated an empty pool against two local ICRC fixtures. One owner made two ICRC-2 deposits of 20,000 each, minted a position with 3,000 of each asset, then traded 100 units 27 times in alternating directions. The fixtures suppressed the replies for a withdrawal of 1,000 to a subaccount and a deposit of 1,000. At the read there were 42 committed records, 32 ordinary operations, two unsettled transfers, **one** pending funding request and 1,000 reserved on the withdrawal side. Both receipts were reconciled using exact ledger block evidence after the read. The wallet’s destination balance stayed at one net payout.

The comparison uses `operation_page(0,32)` alone, then also `balances()` and `admission_capacity()` for the pending funding count, then also `metadata()` and `pool_terms()` for pool status. All five requests and responses matched byte-for-byte across builds. The runner compared both `owner_activity([],32,false)` and `owner_activity([],32,true)` with the same reversed history and independently checked the unsettled filter. It verified that the time and reported memory stayed unchanged across the queries.

The three and five calls approximate wallet needs. Separate reads can span different states. The older page omits admission slot numbers and excludes renewal lanes. The new reader returns one snapshot, a cursor across three lanes and a pause flag. This fixture has no renewal rows, other owners, large IDs, concurrent updates or pagination beyond one page. It does not bound costs on a densely populated pool. See the [separate populated upgrade checks](../README.md) for functional coverage.

## Memory and idle estimate

| Measurement | C13 | C14 | Change |
|---|---:|---:|---:|
| Inspected Wasm bytes | 3,759,600 | 3,781,589 | +21,989 |
| Static span in bytes | 368,177 | 368,385 | +208 |
| Startup reset bytes | 372,273 | 372,481 | +208 |
| Heap base offset | 1,453,632 | 1,453,840 | +208 |
| Initial and observed Wasm linear memory | 31,522,816 | 31,522,816 | 0 |
| Stable memory | 0 | 0 | 0 |
| Status custom sections | 128,961 | 130,423 | +1,462 |
| Status total memory | 35,424,741 | 35,448,192 | +23,451 |
| Status idle cycles per day | 1,769,032,730 | 1,769,631,857 | +599,127 |

The static span is `data_end - static_data_base` inside the 481 existing 64 KiB pages. The [archive comparison](../archive.json) pins the same policy digest and an identical fresh and KEEP successor Wasm. The [reader](../../../src/book/owner_activity.rs) scans the existing request index without persisting an extra cursor or rows. Wasm and stable allocation stayed flat from opening through the 32 admissions and the read. This does not resolve free space within pages or measure per-owner retained bytes.

The status total increased by the binary and custom section deltas. The status idle estimate rose 0.034%. These are fresh instance status fields, with no day-long observation here. The [earlier C13 measurement](../../../evidence/idle13.json) had the same heap and 534 fewer bytes of canister history (414 instead of 948), explaining its smaller total of 35,424,207. No earlier swap or upstream performance figures are extrapolated to C14.

## Reproduce locally

From this directory, review [the runner](measure.mjs), [tick adapter](strict-tick.mjs), [comparison](compare.mjs) and pinned input helpers before use. The retained logs in `c13-a`, `c13-b`, `c14-a` and `c14-b` contain the observations and PocketIC viewer summaries. The viewer’s loopback URLs expire when each instance exits. The stored comparison needs Node 24, the local archive and the earlier C13 report only.

```sh
sha256sum --check SHA256SUMS
node compare.mjs | cmp results.json -
```

For a new local run use the original pinned workspace paths, Node 24.22.3, the cached test dependencies, prepared registry, ledger and C13/C14 images and pinned PocketIC binary. The manifests name absolute paths. Use unused loopback ports and new run labels. The runner refuses to overwrite a run directory. It uses Linux procfs to shorten local socket paths, a fresh application subnet, deterministic time slicing, standard instruction limits, a 1,024 MiB trace budget and a 32-execution capture ceiling. The trace starts after the money movements and ends before reconciliation. Only non-replicated queries are counted. The comparison rejects missing, duplicate, truncated or incomplete execution evidence and mismatched repetitions.

```sh
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
node measure.mjs 13 fresh1 39471
node measure.mjs 14 fresh1 39472
node measure.mjs 14 fresh2 39473
node measure.mjs 13 fresh2 39474
node compare.mjs fresh1 fresh2
```

The runner pins the PocketIC binary, helpers, lockfile, manifests and ledger. The RSX loaders check Wasm and codec digests before installation or import. The comparison matches execution sequence numbers to actual calls, including both uses of the same method. Viewer generation identifiers and ports change between runs, so raw log hashes also change.
