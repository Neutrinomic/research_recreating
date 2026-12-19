# Catalog V2 fill storage on local PocketIC

The installed release reached **5,161,536 retained fills across 128 pools**. PocketIC reported 926,351,360 Wasm heap bytes, zero stable bytes and 927,514,510 total memory bytes. Its reported idle estimate at this point was 24,560,178,606 cycles per day.

The [original 64-pool measurement](../../../target/index/catalog-growth-v1-profile.log) ended at 3,064,384 rows and 556,859,392 heap bytes. The larger fixture retained 2,097,152 additional rows and used 369,491,968 additional heap bytes. The difference describes this particular workload and includes the larger pool directory.

The [saved report](target/run.SEjorRG8/report.json), [measurements](target/run.SEjorRG8/measured.json) and [raw log](target/run.SEjorRG8/profile.log) cover one local KEEP rehearsal. Both Wire clients and the installed module hashes were checked.

| Stage | Pools | Retained fills | Wasm heap bytes | Total memory bytes |
| --- | ---: | ---: | ---: | ---: |
| Fixture | 0 | 0 | 31,522,816 | 32,694,069 |
| Fixture | 1 | 32,768 | 31,522,816 | 32,694,069 |
| Fixture | 1 | 250,000 | 61,079,552 | 62,250,805 |
| Fixture | 1 | 500,000 | 105,119,744 | 106,290,997 |
| Fixture | 1 | 999,997 | 193,200,128 | 194,371,381 |
| Fixture | 32 | 2,015,805 | 372,113,408 | 373,284,661 |
| Fixture | 64 | 3,064,381 | 556,859,392 | 558,030,645 |
| Fixture | 96 | 4,112,957 | 741,605,376 | 742,776,629 |
| Fixture | 128 | 5,161,530 | 926,351,360 | 927,522,613 |
| Installed V2 after KEEP | 128 | 5,161,530 | 926,351,360 | 927,514,510 |
| V2 after shared allowance | 128 | 5,161,533 | 926,351,360 | 927,514,510 |
| V2 at capacity | 128 | 5,161,536 | 926,351,360 | 927,514,510 |

## What the fixture measures

The catalog protects 32,768 fill rows for each of 128 registered pools. Another 967,232 rows can be shared. Multiplying the prefix by 128 and adding the shared allowance gives 5,161,536 rows. Equivalently, one source can reach 1,000,000 while 127 retain their first 32,768 rows.

The [fixture module](growth_seed.rs) is a byte-for-byte copy of the catalog's [controller-only measurement helper](../../index/test/growth_seed.rs). Its Rust entry point runs only in the disposable baseline. It calls the same page commit function as `ingest`, using at most eight rows per page and 8,192 rows per fixture call. The [scenario](capacity.mjs) first checks that a non-controller cannot invoke the helper. It uses [static pool replies](../../index/test/growth.mjs) encoded with the reviewed `expanded8` client. Each peer reports one million fills and returns the same valid public record. The synthetic sources carry no funds.

The baseline loads 999,997 rows on the first pool, 32,768 on each of the next 126 pools and 32,765 on the last pool. It marks the first row of the first pool saved. After KEEP, the test checks the installed module digest, confirms that the population method is absent, and compares both 64-entry discovery pages, every pool's capacity and totals, and the final record in each feed. It checks a reverse pair lookup for the newest pool. An empty owner page must still advance to the second half of the directory. At capacity, a new 129th peer cannot be registered. These checks sample row contents and independently verify expected amounts. They do not retrieve all five million rows individually.

The release then requests eight rows from the first source. Three shared rows fit. Another pool at its protected limit cannot grow, and the last pool can still import three protected rows. Further growth on that pool fails without moving its totals or acknowledging any backlog. The caught-up first pool can poll successfully. An acknowledgement that skips the next row fails. The next contiguous acknowledgement succeeds, repeating it has no effect, and row 3 remains pending. Export acknowledgements release no storage.

The memory figures come from the local management canister. The reported idle burn is PocketIC's estimate, and cycle balances include test setup and probes. The measurement omits LP position snapshots and preferences. It does not estimate production throughput, IC costs or capacity under a mixed workload, or demonstrate V1-to-V2 migration. That requires separate evidence.

## Reproduce locally

Use this prepared workspace with the approved V2 release, its independently built disposable fixture, the existing `expanded8` and ledger fixtures, dependencies and reviewed local tools. Only the disposable build has the following extra declaration in its copy of `src/lib.rs`.

```rust
#[path = "../test/growth_seed.rs"]
mod growth_seed;
```

Review [the runner](run.sh), [its scenario](capacity.mjs), imports, [input digests](inputs.sha256) and [the verifier](verify.py). The runner uses a fresh directory under `target`. It builds no release and installs no dependencies.

```bash
cd rangeswap/services/catalog14/storage
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
bash run.sh
```

To recheck the saved local report in that directory, use the commands below.

```bash
set -euo pipefail
out=target/run.SEjorRG8
(cd "$out" && sha256sum --quiet --check checksums)
python3 -I -B verify.py "$out" | cmp - "$out/measured.json"
```
