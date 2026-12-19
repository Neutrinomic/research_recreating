# Catalog V1 to V2 compatibility

The [offline comparison](verify.py) checks the prepared catalog images, archived source inputs and generated Wire interfaces for discovery, position lookup and activity export (J1, J12 and J20). This is local evidence for the two specific builds in [the report](archive.json).

The compatibility check and all 13 rejection controls passed for this pair.

| Artifact | V1 | V2 |
|---|---:|---:|
| Verified source records | 411 | 432 |
| Verified outputs | 19 | 19 |
| Installed Wasm bytes | 1,099,900 | 1,112,505 |
| Static data end | 1,191,185 | 1,191,265 |
| Heap base | 1,191,200 | 1,191,280 |
| Startup reset bytes | 109,841 | 109,921 |
| Initial linear memory | 31,522,816 | 31,522,816 |

The [V1 manifest](../../../target/index/catalog-growth-v1/build/catalog.manifest.json) has SHA-256 `841df0c89a2ebd07b935490b6404dd526c264f68f57ac47d98d39ac44397ea62`. Its [V2 successor](../../../target/index/catalog-growth-v2/build/catalog.manifest.json) has SHA-256 `86a3a5f4b16750d444f487b5a2d6487b511a6d6d9348423a82bf0d6b478d535a`. The [preflight](../../../target/index/catalog-growth-v2/preflight.log) returned a compiler policy match.

The V2 archive embeds all 21 V1 artifacts. After normalizing the recorded project root, 402 earlier inputs are identical. Nine changed files comprise three Rust files, two catalog test scenarios, two catalog documents and two shared test helpers. Those helpers are the registry and pool `rehearse.mjs` modules. The report lists each reviewed digest. The separate storage fixture is excluded from this release comparison.

## What changes for a client

The original 23 methods comprise 14 queries and nine updates. The V2 client adds one query, `owner_pools_page(owner, after, limit)`. Start with no cursor. A valid limit is 1 through 64. An invalid owner, cursor or limit produces no page. On a valid page use `next` as the exclusive cursor for the following request. A hidden pool still counts toward `examined`, so a page can return zero visible IDs with a cursor. End traversal when `next` is absent.

| Read or update | V1 | V2 |
|---|---:|---:|
| `pools` maximum returned IDs | 64 | 64 |
| `owner_pools_page` maximum examined entries | unavailable | 64 |
| `positions` maximum rows | 32 | 32 |
| `activity` and `pending` maximum rows | 100 | 100 |
| `admin_changes` maximum rows | 32 | 32 |
| `ingest` and `refresh` maximum accepted batch | 8 | 8 |
| Unpaged `get_user_pools` maximum returned IDs | 64 | 128 |

The older `get_user_pools` query still returns all visible IDs. Its maximum grows with the catalog capacity. A client that needs bounded reads should use the new query. Entries are a catalog projection and may change between calls. A wallet should verify current ownership directly at the pool before relying on a position.

The per-pool fill limit remains 1,000,000. Each pool retains the original protected prefix of 32,768 and pools share another 967,232 rows. Doubling the number of slots increases the theoretical aggregate fill limit from 3,064,384 to 5,161,536. This arithmetic does not demonstrate that a full catalog can serve a particular load.

## What was checked

* The script pins the V1 and V2 manifests, Wasm, source snapshots, compiler policy and checksums. For each image it verifies 19 outputs and streams all decoded source bytes against the original manifest. It requires the complete predecessor artifact set in the V2 archive, including the archived V1 sources, manifest and checksums.
* The constructor and every old method are compared with generated type references expanded. Field order, method mode, scalar widths, nested data, visitor limits, allocated bytes and request and reply limits all count. The new response is an optional record containing the owner, visible IDs, count examined and optional continuation in that order. The script compares the generated TypeScript metadata as JSON without running the client or archived code.
* The memory comparison checks the retained directory and root declarations, operator policy, peer declarations and consent code. It permits movement of the static data end, aligned heap base and reset span inside the existing memory layout. It checks the before and after verification receipts for both modules, the preflight pair and the build log.
* The [historical V1 report](../../../target/index/catalog-growth-v1/report.json) records 26 completed checks. The verifier checks 59 proof input hashes and 24 linked reports, including eight installed scenarios. These are historical V1 results. The historical report marks implementation correspondence unresolved and qualification false.
* Negative controls alter copies in memory after the artifact checks. They exercise rejection of missing inputs, dependency drift, a changed page bound, a different predecessor, omitted predecessor Wasm, policy drift, memory drift, a modified constructor or old method limit, an update in place of the new query and reordered response fields.

## Reproduce offline

Review [verify.py](verify.py), then run from this directory using Python 3.11 or later.

```sh
sha256sum --check SHA256SUMS
python -I -B verify.py | cmp archive.json -
```

The check uses the standard library only. It expects the original absolute build locations, the proof and CLI reports and the reviewed project source files. Staged source paths are treated only as labels inside the archives. The verifier neither reads nor swaps that staging directory. A change to a checked project input requires reviewing the source difference before interpreting a mismatch.

This comparison covers artifact identity and declared interfaces. It does not execute Wasm or rerun native, model or populated KEEP tests. A successful preflight alone cannot establish runtime migration or release readiness.
