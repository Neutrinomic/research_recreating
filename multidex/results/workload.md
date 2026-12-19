# Local exchange workload

This first matrix overlapped the installed rehearsal. The [review](REVIEW.md#performance) reports a [separate run](isolated-workload.json) on the same release without the other project suites running. Both are local harness timings.

**1,152 timed orders completed and produced 576 paired fills** on 12 fresh
PocketIC installations. No timed order was refused, timed out or left
outstanding. In the busiest case, six queued requests from 12 funded principals
yielded **296.78 updates/s and 148.39 fills/s**. Rates across its three runs
ranged from 236 to 375 updates/s. Each run reached a hard limit of 128 lifetime
order records during the subsequent capacity test. The results describe short
local workloads and do not establish sustainable production throughput.

The installed exchange Wasm had SHA-256
`c79849ad68e23f2011acf8b873aad4ed839252dbfdb70386a9b7d62807e34784`.
The [machine-readable results](workload.json) include input hashes, evidence
digests, three individual rates per case, and accounting for two additional
profiled installations. All five ICRC ledgers used local test principals.

## Trading

Each row aggregates three ordinary runs, 288 order updates and 144 fills.
Latency runs from encoding a request through decoding its reply and includes
local client and simulator work. Rates use total elapsed spot time. Cycle
deltas come from the exchange balance.

| Funded principals | Outstanding orders | p50 ms | p95 ms | Updates/s | Fills/s | Cycles/update |
|---:|---:|---:|---:|---:|---:|---:|
| 2 | 1 | 6.41 | 8.28 | 152.89 | 76.44 | 10,168,719 |
| 2 | 6 | 14.05 | 17.06 | 324.70 | 162.35 | 10,168,719 |
| 12 | 1 | 6.95 | 8.73 | 142.28 | 71.14 | 10,309,792 |
| 12 | 6 | 14.28 | 23.11 | 296.78 | 148.39 | 10,309,792 |

All timed bursts drained in one PocketIC tick. The harness independently
matched maker and taker receipts, checked fees and wallet balances, and
verified that each equal-price fill followed committed order sequence.
The experiment does not test how a subnet orders incoming messages.

Outside the timed stream, 12 six-way races on a shared request key produced
12 accepted orders and 60 conflicts. Each run then filled 30 makers with one
order and rejected six further orders at capacity, for 72 expected refusals.
Every installation permitted replay and cancellation while full. All five
reserves reconciled and their ledger block counts stayed unchanged through
trading. Each final withdrawal and its replay produced exactly one additional
ledger block. The test verified its ICRC-3 receipt, fee, recipient and reserve.

## Payments

These measurements start after preparation and any wallet approval. They
include the exchange update and polling to the first confirmed receipt.
All settled in at most two polls. Each withdrawal p95 is the maximum of
six observations.

| Principals | Operation | Confirmations | p50 ms | p95 ms | Exchange cycles/confirmation |
|---:|---|---:|---:|---:|---:|
| 2 | ICRC-2 pull | 12 | 20.90 | 23.52 | 40,641,335 |
| 2 | ICRC-1 withdrawal | 6 | 17.06 | 19.44 | 42,516,742 |
| 12 | ICRC-2 pull | 72 | 18.53 | 25.03 | 40,365,050 |
| 12 | ICRC-1 withdrawal | 6 | 17.93 | 21.36 | 42,541,050 |

## Exchange instruction profiles

The following samples used separate installs with one outstanding order.
Payment totals include replicated callbacks and the timer executor.
Status queries, ledger execution, approvals and preparation are excluded.
The two payment sends were one ledger request and one timer dispatch.

| Sample | 2 principals | 12 principals | Exchange sends |
|---|---:|---:|---:|
| First crossing | 1,735,393 | 1,739,653 | 0 |
| Eighth-wave crossing | 1,914,322 | 2,078,800 | 0 |
| Thirty-maker sweep | 2,218,399 | 2,222,379 | 0 |
| Cancellation at capacity | 2,062,509 | 2,066,403 | 0 |
| ICRC-2 pull | 6,770,960 | 6,770,960 | 2 |
| ICRC-1 withdrawal | 7,566,371 | 7,578,025 | 2 |
| Confirmed withdrawal replay | 575,942 | 576,202 | 0 |
| Empty book query | 331,043 | 331,043 | 0 |
| Full book query | 1,623,814 | 1,016,010 | 0 |

The full book query returned more personal history to the two-person case's
buyer. In the 12-person [crossing comparison](../exchange/target/exchange-load-ouLgvw/crossing.html),
the first crossing touched 11 heap pages and dirtied eight. The eighth-wave
crossing touched 13 and dirtied ten. Heap page charges rose from 1,520,000 to
1,840,000 instructions, accounting for most of the increase. The sampled
exchange heap remained at 481 pages of 64 KiB, and stable memory at zero
pages. All 46 execution charges reconciled. The profiler dropped no executions
or instructions and preserved page details. It truncated stack details for
26 executions and module origin details for all 46. Source-level attribution
is therefore incomplete.

Separate process-tree captures covered six conflicting orders each. At two
and 12 principals, CPU time was 30 ms in each window, wall time was 54.6 and
56.0 ms, and peak summed RSS was 898 and 846 MiB. Both captures had only two
resource samples and no reported drops. CPU counters use OS tick resolution.
Summed RSS can double count shared pages. These are PocketIC process costs,
including the ledgers and simulator overhead. They cannot establish exchange
memory requirements or sustained server capacity.

## Reproduce

Follow the [workload setup and definitions](../exchange/measurement/README.md)
and run `./measurement/run.sh` from `exchange/`. Each run writes a fresh
directory under `target/` containing the summary, all SDK receipts,
per-request observations, raw compressed traces and host profiles. This
run used [the release manifest](../exchange/artifacts/release/exchange.manifest.json).
The [raw summary](../exchange/target/exchange-load-ouLgvw/summary.json)
and comparison link refer to this local build directory.
