# Finding positions and keeping the catalog current

**The local catalog now accepts all 128 pool generations that registry V5 can retain.** Existing clients can read the entire owner list. The [local upgrade](services/catalog14/managed/README.md) preserved the first 64 entries and resumed an in-progress ownership refresh and fill import. A signed owner later withdrew from the retired 128th generation. Retrying the same close paid nothing extra.

The upstream [position index](../SPEC.md) and this catalog help users find a pool. The pool itself holds positions and funds. All results below come from local PocketIC or offline checks. The [release blockers](IMPLEMENTATION.md#release-blockers) still apply.

## Find a holding

1. **For normal browsing**, use [`listing(owner)`](services/catalog14/wallet/README.md) for a single call to `get_user_pools`. Six single-query listings matched the paged reads in the [wallet test](services/catalog14/wallet/evidence.json). The response includes up to 128 principals. A followed pool can appear without a position. A hidden pool can still hold funds.
2. **To bound a read**, call `owner_pools_page(owner, after, limit)` with no initial cursor and a limit of 1–64. The server examines keys before filtering. Keep reading while `next` is present, even if `pools` is empty. The page cursor is the final principal examined. Discard a walk that conflicts with the final complete read or crosses accounts.
3. **If a holding is missing**, use [direct recovery](services/portfolio/README.md) across the registry's active, retiring and retired pages. Keep the original creation number. A new pool on the same pair and fee tier can have a different owner list and no claim on the old pool's assets.
4. **Before an exit**, check the original pool, owner, token ledgers, live amounts, fee, recipient and order state again. Recover the request by number in [owner activity](services/owner-activity/README.md) if a reply is lost. Never create a second payment solely because the catalog is late.

The [managed rehearsal](services/catalog14/managed/result.json) used 128 paid generations on build 14. The old catalog refused registrations 65 and 128. After KEEP, both clients returned 128 explicit follows. One test followed the only visible entry through 127 empty pages. The separate direct scan found four LP positions, including a hidden one and a retired one. The retired pool at creation 267 delivered 2,997 and 2,996 atoms on its respective local ledgers. These amounts belong to that test fixture.

## Maintain the projections

Start with [registry discovery](services/catalog14/roster/README.md). Read every active, retiring and retired generation. Review missing active entries with the controller and use direct recovery for missing historical entries. Approvals include the exact generation, creator, ordered ledger pair, spacing, tier and reviewed module digest. An unchanged pair cannot substitute for these checks. If the registry revision changes during discovery, discard the list. A changed module needs separate review. This scan reads recorded identities and assumes trusted peers.

In the [combined rehearsal](services/catalog14/round/target/current/report.json) the scanner found 64 missing entries before KEEP. After enrollment, it admitted all 128 to the preview list. One altered approval digest excluded exactly that pool in a separate read. A full preview visited every source including the retired one. The clean pass took 1,024 queries with no updates. Schedule visits within a budget and avoid running an entire sweep per user request.

The [operator helper](services/catalog14/sync/README.md) previews work before a host enables updates. Keep the approved roster in a stable order and run one worker per source. A visit can refresh one eight-position page and import one eight-fill page independently. Retired entries remain eligible. The host supplies the schedule, authenticated transport and reviewed grant revision. There is no autonomous catalog timer. The controller still owns enrollment, grant changes and export acknowledgement.

In [eleven installed visits](services/catalog14/sync/test/README.md) the operator dispatched four updates. Removing its grant between the two actions prevented ingestion. After an accepted import lost its reply, a restarted worker observed the current prefix and sent no update. The controller's saved prefix stayed at 1 with fills 2–4 still pending.

The [other upgrade scenario](services/catalog14/continuity/README.md) exercised a replacement on the same pair. It preserved consent previews and an unfinished refresh, restarted on ownership changes and advanced the saved prefix only in order. The [Reactor check](services/catalog14/target/strict/reactor.json) upgraded the catalog while the separate receiver was paused. After resumption the public catalog and Reactor each confirmed four fills. The private pool archive retained nine transaction records. An exporter still needs independent durable storage before it can request an acknowledgement.

## Capacity and local measurements

| Limit or observation | 64-pool predecessor | 128-pool upgrade |
|---|---:|---:|
| Total retained fill allowance | 3,064,384 | 5,161,536 |
| Protected rows per generation | 32,768 | 32,768 |
| Shared extension | 967,232 | 967,232 |
| Maximum from one source | 1,000,000 | 1,000,000 |
| Preference keys across the catalog | 65,536 | 65,536 |
| Full fill workload, sampled Wasm heap bytes | 556,859,392 | 926,351,360 |
| Prepared Wasm bytes | 1,099,900 | 1,112,505 |

The [fill workload](services/catalog14/storage/README.md) kept 5,161,530 rows across KEEP. The release imported the three remaining shared rows and three protected rows, refused further growth and still allowed ordered acknowledgements. Registration 129 was refused. Retiring a pool or marking records saved does not free slots.

The [combined workload](services/catalog14/pressure/README.md) added 1,280,000 published positions, 1,280,000 staged positions and all 65,536 preferences simultaneously. Peak sampled heap was 1,842,872,320 bytes. The release published a full 10,000-position snapshot and restarted another without exposing a mix of old and new owners. Local modeled idle use at the final sample was 47,975,493,547 cycles per day. The two storage fixtures used accelerated synthetic input. Real update latency, allocator fragmentation, controller history and growth under churn remain separate concerns. Neither fixture method exists in the upgrade image.

The [six local profiles](services/catalog14/profile/README.md) compare identical 64-pool cases before and after the change, then a 128-pool case. At 64 pools the first preference change and eight-row import had identical cycle charges on both versions. At 128 pools a single import used 89,035,042 catalog cycles. [Two competing imports](services/catalog14/profile/target/run.ykxkbPKF/pair.html) used 177,386,656 cycles and committed the same eight rows. The [complete owner list](services/catalog14/profile/target/run.ykxkbPKF/walk.html) took 561,536 instructions. Reading two pages used 980,759 before any final consistency check. The complete listing is the lower-cost choice at this bound for the measured sparse account. Peer charges are excluded. This comparison sets no production load target.

## Upgrade and verification

The [compatibility check](services/catalog14/archive/README.md) compared all 23 existing methods, the constructor, archived inputs, outputs and compiler policy. The sole additional query is `owner_pools_page`. The stored directory and grant representations did not change. V1 and V2 here identify the two **fill-growth builds**. They are separate from the earlier root schema migration.

| Role | Prepared Wasm SHA-256 |
|---|---|
| [Installed predecessor](target/index/catalog-growth-v1/build/catalog.manifest.json) | `ec2c14637c8b07d9984d0f1ba55dfb75d60651982da553da84aee34ddc11d8f2` |
| [Strict upgrade](target/index/catalog-growth-v2/build/catalog.manifest.json) | `4b2b5ff705fa0ba3660ceb956c756e5a93deb5f836646b4f228883d6b2bd7161` |
| [Separate ordinary build](services/catalog14/target/checked/build/catalog.manifest.json) | `861da8b0a0eafd8f78428a3a8ec2af8dc5d82d82013ba11d3230fddeb17ee2d8` |

The [ordinary RSX plan](services/catalog14/target/checked/report.json) passed 26 checks. The [strict run](services/catalog14/installed.sh) repeated its eight installed scenarios against the exact upgrade image and added the populated Reactor transition. The release, ordinary build and synthetic population images have distinct receipts. RSX rejected an earlier cached Wasm whose exports disagreed with the generated Wire interface. The retained build procedure uses empty build directories and checks exports and predecessor policy before rehearsal.

On the exact local fixture, retain the predecessor's identity, grants, existing totals, oldest unsaved sequence and last published revisions. After KEEP, reconcile those observations using both clients before resuming the worker. After accepting rows beyond the old limits, use a reviewed forward repair. An older image cannot enforce the expanded budget. Reinstalling would discard state.

The [registration and paging models](verification/catalog14/README.md), [arithmetic checks](verification/catalog14_bounds/BOUNDS.md), [operator model](verification/catalog_sync/README.md) and [local verification guide](services/catalog14/README.md) describe assumptions, fault controls and reproduction. The tests cover the stated paths. Universal implementation correspondence, full compatibility with every upstream method and production readiness remain unresolved.
