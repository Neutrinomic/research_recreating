# J19 local collection costs

The C15 index added **1,151.8 pool cycles per successful claim** on average (0.0094%). The new state query returned inventory and protocol counters together in 85 Wire bytes, down from 183 bytes across two C14 replies. Its measured instruction count fell by 65.1%. C14's reads can see different revisions during concurrent updates. The fixture held state unchanged between them.

## Collection

Each fresh installation ran [the same fixture](../fixture.mjs) on registry V6 with one LP, two local ledgers and two trades per round, using 20,000 and 18,000 input units. All six installations matched on the 20 event indices, timestamps, inventories, LP payments and ledger balances. Each collection credited the designated receiver with 11 and 10 units of internal balance. After 20 rounds the balances were 220 and 200. The receiver's external ledger balances stayed zero.

The first ordinary pair ran C14 then C15. The second reversed the order. The table combines both. Each sample covers the pool's synchronous `collect_protocol` call from client submission to the decoded result. Fixture funding, swaps, LP claims and setup checks are excluded.

| Result | Calls per image | C14 mean cycles | C15 mean cycles | C14 p50 / p95 ms | C15 p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Collected | 40 | 12,283,548.1 | 12,284,699.9 | 5.107 / 6.423 | 5.575 / 7.341 |
| Too early | 38 | 8,312,960 | 8,312,982 | 4.223 / 5.481 | 4.508 / 5.504 |
| Already empty | 40 | 8,312,960 | 8,312,982 | 3.994 / 5.001 | 4.200 / 5.137 |

A pilot caught a periodic debit of roughly 24.8 billion cycles in the twelfth call after the seven-day time jumps. The final [scenario](claims.mjs) advances 40 extra PocketIC ticks before measuring the early and accepted calls, recording the change over these ticks separately. Eighteen windows per run showed a debit. The totals over these ticks alone were 222,973,593,498 cycles on C14 and 223,124,924,398 on C15, a difference of 151,330,900. These are isolated observations of background charges. They omit charges outside those ticks and cannot establish a recurring storage rate.

## Public accounting

Each latency cell covers 40 completed reads, including 10 waves of four concurrent clients for the burst column. The snapshot was taken with nonzero accrued protocol amounts before the twentieth collection. The C15 history at that point contained 19 claims. The [reader](../client.mjs) verified every page, total, sequence, amount and timestamp against the fixture. The [evidence](evidence.json) also records a one-claim history, request bytes, maximum reply bytes and completions per second. No measured query window changed the pool's cycle balance.

| Operation | Replies | Total reply bytes | Single p50 / p95 ms | Burst p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: |
| C14 `metadata` plus `pool_terms` | 2 | 183 | 0.838 / 1.025 | 1.976 / 22.789 |
| C15 `token_amount_state` | 1 | 85 | 0.470 / 0.747 | 1.005 / 22.815 |
| C15 history, limit 1 | 19 | 1,847 | 9.434 / 13.107 | 24.542 / 35.424 |
| C15 history, limit 16 | 2 | 385 | 0.962 / 1.596 | 12.021 / 23.454 |

Prefer full pages when displaying a populated history. The single state read reduced median latency but did not improve the four-reader p95 here. Ordinary queries were warm and may reuse cached responses. Timings include local transport and client work, with nearest-rank percentiles. Rates use summed call or wave duration, excluding eligibility waits. These observations cannot predict live response times, throughput or network charges.

## Instruction profiles

The two separate profiled installations captured only the last snapshot, successful collection and, on C15, the two public pages after collection. The [C15 execution view](claim.html) selects the collection. All seven expected calls across both images were retained. Aggregate instructions and page counts are complete. Source attribution was disabled by a one-range origin limit and update stack detail was truncated. Both images recorded 481 heap pages of 64 KiB and no stable pages throughout these windows.

| Call | C14 instructions | C15 instructions |
| --- | ---: | ---: |
| Snapshot, nonreplicated | 1,190,646 | 415,232 |
| Collection 20, replicated | 2,888,121 | 2,888,569 |
| Twenty claims, two nonreplicated pages | Unavailable | 1,136,549 |

The final collection's execution and ingress charges reconciled to 12,310,242 and 12,311,138 cycles respectively. Both updates spent 2,320,000 instructions on page charges. The post-collection C15 history pages contained 16 and four entries and used 278 and 119 reply bytes.

## Repeat locally

Review the [driver](measure.py), [input hashes](inputs.json), scenario and [verifier](verify.py). From `services/protocol-claims` run the first command to check the retained artifacts. Fresh runs use the pinned local CLI 0.1.5, PocketIC profiler, Node 24, Python 3.11+ and existing dependencies. Each command prints its own directory below `profile`.

```sh
python3 -I -B profile/verify.py
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
python3 -I -B profile/measure.py c14 ordinary
python3 -I -B profile/measure.py c15 ordinary
python3 -I -B profile/measure.py c15 ordinary
python3 -I -B profile/measure.py c14 ordinary
python3 -I -B profile/measure.py c14 trace
python3 -I -B profile/measure.py c15 trace
```

Assign the directories to `A14`, `A15`, `B15`, `B14`, `T14` and `T15` in that order. The verifier expects C14 first within each pair.

```sh
python3 -I -B profile/verify.py --run "$A14" "$A15" "$B14" "$B15" "$T14" "$T15"
```
