# Local catalog profiles for V1 and V2

At 64 pools the catalog spent **the same cycles** in both versions for a preference change, an eight-row import and two competing imports. The V2 full owner list took 1,987 more instructions (0.49%). The fill capacity query was unchanged.

At 128 pools, fetching one page capped the search at 64 entries. Starting without a cursor, the complete two-page lookup used 74.7% more instructions than the full owner list for this sparse portfolio. Consumers must read the second page even when the first is empty. Serializing imports by source avoids a second full set of callbacks for a refused page.

## Measured catalog charges

These are cycles after the status probe adjustment, per first measured journey. Local public queries showed zero net catalog cycle debit. The two competing calls together produced one accepted page and one refusal. The journey names open standalone RSX Profiler comparisons.

| Journey | V1, 64 pools | V2, 64 pools | V2, 128 pools |
| --- | ---: | ---: | ---: |
| [Change preference](target/run.ykxkbPKF/follow.html) | 7,679,236 | 7,679,236 | 7,679,794 |
| [Import eight rows](target/run.ykxkbPKF/ingest.html) | 88,371,010 | 88,371,010 | 89,035,042 |
| [Two competing imports](target/run.ykxkbPKF/pair.html) | 176,217,312 | 176,217,312 | 177,386,656 |

## Instructions per journey

The full owner list, capacity, preference and import comparisons use V1 as the baseline at 64 pools. Last-page and two-page comparisons use the full V2 list at 128 pools as the baseline. Each import includes the catalog update and 12 reply callbacks.

| Journey | V1, 64 pools | V2, 64 pools | V2, 128 pools |
| --- | ---: | ---: | ---: |
| [Full owner list](target/run.ykxkbPKF/owner.html) | 403,416 | 405,403 | 561,536 |
| [Fill capacity](target/run.ykxkbPKF/capacity.html) | 338,272 | 338,272 | 424,007 |
| [Change preference](target/run.ykxkbPKF/follow.html) | 570,618 | 570,618 | 570,897 |
| [Import eight rows](target/run.ykxkbPKF/ingest.html) | 9,172,005 | 9,172,005 | 9,504,021 |
| [Two competing imports](target/run.ykxkbPKF/pair.html) | 18,081,656 | 18,081,656 | 18,666,328 |
| [Last owner page with one match](target/run.ykxkbPKF/latest.html) | — | 410,096 | 492,175 |
| [Complete two-page owner walk](target/run.ykxkbPKF/walk.html) | — | — | 980,759 |

The empty first page at 128 pools used 488,584 instructions. The single last-page measurement assumes an existing cursor.

## Local timing

Median / nearest-rank p95 in milliseconds, with tracing off. The sample count applies to each available version.

| Journey | Samples | V1, 64 pools | V2, 64 pools | V2, 128 pools |
| --- | ---: | ---: | ---: | ---: |
| Full owner list | 24 | 1.10 / 2.33 | 0.78 / 1.54 | 0.95 / 1.51 |
| Fill capacity | 24 | 1.02 / 1.21 | 0.75 / 0.86 | 0.85 / 1.29 |
| Change preference | 20 | 4.46 / 6.82 | 4.75 / 5.75 | 4.13 / 5.30 |
| Import eight rows | 8 | 21.07 / 24.13 | 22.78 / 25.91 | 24.21 / 25.93 |
| Two competing imports | 4 | 45.53 / 49.37 | 46.01 / 47.92 | 51.28 / 53.79 |
| First owner page with no matches | 24 | — | — | 1.33 / 1.83 |
| Complete two-page owner walk | 24 | — | — | 2.06 / 3.33 |
| Last owner page with one match | 24 | — | 0.79 / 1.73 | 1.01 / 1.33 |

## Method

The [scenario](scenario.mjs) installs the exact V1 or V2 release in a fresh PocketIC instance. Both versions use the same local [static WAT sources](../../index/test/growth.mjs), generated clients and ledger fixtures. Each source reports a million available records. Only the first pool starts with eight imported fills. No synthetic population method is installed.

One account follows the last principal in directory order. Another follows the first. The timed `follow` update changes the second account's preference. The first owner's lookup must still return exactly the last pool. There are no indexed LP positions. Each timed public query uses a distinct deterministic caller to avoid reusing cached replies. The owner argument stays fixed. At 128 pools, the first owner page is empty with a continuation and the last page contains the one match. The full walk times both requests through decoding the second page, including construction of its cursor. At 64 pools the first owner page already contains the result.

One ordinary and one traced fixture per case reproduce the same first calls. In order they measure the full owner list, fill capacity, a preference change, one eight-fill import and two concurrent imports against the same cursor. The V2 page checks follow. Every concurrent pair submits both requests before collecting either reply. Exactly one commits and the other returns false. The ordinary fixture then takes additional timing samples, alternating the preference flag, advancing the import cursor and testing repeated contention. It ends with 104 rows, while the traced fixture finishes at 24. Both verify totals with the saved cursor still at zero.

Each cost is for the first measured journey only. Two adjacent status readings independently calibrate the 1,566,000-cycle management probe debit. Subtracting that debit from the ordinary before/after balance difference gives the same amount as the corresponding trace's execution, ingress and transmission charges after refunds. Each trace uses a separate window. The runner persists it before clearing only that completed local trace with generation and last-sequence guards. The verifier checks the execution counts, outcomes, no dropped instructions or missing detail, identical request sizes across matched versions and zero heap or stable memory growth. These are catalog-side charges. Peer costs, setup and status probes are excluded.

The [machine-readable report](target/run.ykxkbPKF/measured.json) gives ordinary sample counts, median, nearest-rank p95, successful journeys per second of timed windows, refusals, outstanding calls, payload sizes, memory page counts and charge breakdowns. One pair is one journey ending with two replies. All measured journeys completed with no timeouts. Its timed rate excludes setup, status measurements, assertion work and idle time. It does not estimate saturation throughput. The p95 is the maximum for eight ingestion and four pair samples. The shared local host, static peers, short runs and sparse portfolio limit generalization. The [full archive test](../storage/README.md) covers a separate storage workload.

## Reproduce locally

Review the [runner](run.sh), [test](scenario.mjs), [verifier](verify.py), imports, [artifact and client digests](inputs.sha256) and local tools. Run in the existing prepared workspace. The runner checks the installed tool digests, binds its profiler requests to loopback, uses no external network, and writes to a new directory. Required dependencies are already present.

```bash
cd rangeswap/services/catalog14/profile
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
bash run.sh
```

To recheck the archived run in this directory, use the commands below.

```bash
set -euo pipefail
out=target/run.ykxkbPKF
(cd "$out" && sha256sum --quiet --check checksums)
python3 -I -B verify.py "$out" | cmp - "$out/measured.json"
```
