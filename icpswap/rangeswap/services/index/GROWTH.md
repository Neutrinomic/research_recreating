# Catalog fill growth

The old archive refused to ingest any page once the source reported more than 32,768 records. A user whose exporter was one page behind could no longer fetch that page. The new archive accepts a source count through 1,000,000 and keeps the existing inclusive prefix, amount totals, receipt cursor and pool identity. The generated owner layout is unchanged. The archive is a public projection and never decides whether a pool trade can execute.

## Admission

All 128 pools share one Store. Preserve an independent 32,768-row allowance per pool, including retired pools and future registrations. A further 967,232 rows are shared across pools. A single busy pool can grow to 1,000,000 when the shared budget is unclaimed. The total fill ceiling is 5,161,536 rows. These are row limits and do not guarantee memory or throughput.

An accepted import retains the existing read limit of eight rows. The caller must remain authorized, the source must still match and its record and sequence numbers must not regress. Compute available space from the lengths of up to 128 retained maps. Read no more than the remaining budget. If another pool imports first, recheck the budget in the committing turn. Reject a batch that no longer fits, preserving the earlier data for a retry. The next request can consume a shorter final page. Never evict a row, mark a pending row saved, or infer that a record count observed before admission is a completed import.

At exhausted shared capacity, previously reserved rows in a different pool remain usable. Acknowledgements advance only the exported prefix and never give back retained storage. An operator must monitor remaining storage and move future traffic to a separately verified archive or perform a reviewed capacity upgrade before exhaustion. A pool can keep producing fills after this catalog reaches its limit. Preserve unexported records and their authoritative source.

## Evidence plan

The bounded model scales two pools to one reserved row each plus two shared rows. Two independent requests can both see space before either commits. A fault uses only the first observation. Check the original exporter path, stale replies, contention, a shorter final page, a source beyond the former limit and retained reads and acknowledgements after KEEP. Measure heap growth separately from application throughput. No synthetic population endpoint may be exported by the prepared release.

## Operator query

Call `fill_capacity(pool)`. A missing value means the catalog cannot supply a budget for that pool. The returned row has the following unsigned 64-bit fields.

| Fields | Meaning |
|---|---|
| `count`, `catalog_count` | Rows retained for this pool and across the catalog, including already saved rows. |
| `observed_count`, `observed_at`, `observed_backlog` | Last successfully recorded source count, IC nanosecond observation time and that count minus retained rows. A failed request leaves this observation unchanged. Compare against the pool's live `activity_status`. |
| `reserved_prefix`, `reserved_remaining` | Original per-pool allowance and its unused portion. |
| `shared_limit`, `shared_remaining` | Extra rows usable by any pool that has used its own prefix. |
| `pool_limit`, `catalog_limit` | Maximum accepted source count and aggregate policy ceiling. |
| `remaining` | Maximum additional rows for this pool at this instant. Equals its remaining prefix plus the remaining shared budget. Never add this field across pools. |

The old `totals`, `pending`, `activity`, `acknowledge` and `ingest` calls retain their types and caller rules. An oversized source count above 1,000,000 is refused. At zero remaining space an already caught-up poll may still succeed. When the source is ahead, ingestion returns false and keeps the previous observation. A busy peer's observed backlog can be greater than the capacity available to that pool. If so, preserve that source and initiate capacity planning before retrying indefinitely. Archival and export do not delete stored rows.

## Moving from 64 to 128

The stored maps and published revisions retain the same representation. No saved row is reclassified. A KEEP from the 64-pool release adds 64 protected prefixes and leaves the shared balance unchanged. Both active and retired IDs count. An older image enforces the former limits, so after expansion use a compatible forward repair. Do not reinstall or roll back to the old image on this state. Check the owner list, both public pages, the pending export prefix, the staged refresh and the per-source budget before resuming imports.

## Earlier local measurement at 64 pools

A disposable controller-only fixture builds synthetic history through the same page commit function. It uses two static, read-only IC Wire responses for the source count and repeated public fill. The release itself has no population endpoint. In PocketIC the fixture was upgraded with KEEP to the prepared application, which imported the last two shortened pages via inter-canister reads. The sample exposes 64 pools, one with a million rows and the others at 32,768. These are storage observations for this workload, with no LP or preference backlog. They are not a production capacity estimate or an end-to-end throughput measurement.

| Total rows | IC reported Wasm heap bytes |
|---:|---:|
| 0 | 31,522,816 |
| 32,768 | 31,522,816 |
| 250,000 | 61,079,552 |
| 500,000 | 105,119,744 |
| 999,997 | 193,200,128 |
| 2,015,802 | 372,113,408 |
| 3,064,384 | 556,859,392 |

Stable bytes were zero. Full archive growth was 525,336,576 heap bytes above the initial allocation. The release still served a page, accepted the next contiguous acknowledgement, reported zero available growth and refused another fill on a protected pool after shared capacity was exhausted. Measure actual memory, cycles and other owners separately. The row budget does not preallocate pages or override IC resource limits.

## Rehearsal

Use the [catalog verification steps](README.md) with `wat2wasm` from WABT on PATH. The ordinary gate installs only the release. Its [growth scenario](test/growth.mjs) uses a deterministic mock pool reporting a million rows and an over-limit peer. Neither source has custody. The native test checks stale final replies, capacity exhaustion, acknowledgements and protected prefixes with full row counts.

To check the pre-growth client without a fill budget endpoint, run `cdk-rsx upgrade rehearse` with the earlier catalog manifest as baseline, the new release as candidate, and `--scenario test/growth-keep.mjs`. With a populated directory, unfinished scan and pending export, the original client first demonstrates that the old catalog refuses a busy source. It then imports from the same source after KEEP and reads 100-row pages through the original codec.

For the optional large storage measurement, use a separate disposable copy of the exact source snapshot and its test helpers. Only in that copy, append the following declaration to `src/lib.rs`.

```rust
#[path = "../test/growth_seed.rs"]
mod growth_seed;
```

Build that copy as a local baseline with the same compiler policy in a fresh output directory. Never use that fixture as the release or deploy it. Rehearse from that fixture to the independently verified release using `--scenario test/growth-profile.mjs`. Read the `CATALOG_GROWTH` lines from the captured log and confirm the last installed module hash. The profile scenario explicitly checks that the candidate lacks the population method.
