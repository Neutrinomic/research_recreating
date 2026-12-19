# RangeSwap catalog

## Design

The catalog is a public projection for J1, J2, J12 and J20 with scoped J21 administration. Funds, permissions, settlement receipts and the authoritative owner stay on the pool. This service holds no ledger authority. It does not sign, trade, pay, consume the pool's Reactor queue or acknowledge settlement. Its only outbound methods are reads on controller-selected peers. IC sends those reads as inter-canister calls. Remote replies may be late, lost or malformed.

* A controller registers a pool and its registry. Direct registration with the anonymous registry is limited to pools that report no registry and no creation. For managed pools the registry must return the same live creation, pool, creator, ledgers, tier and spacing. Governance must maintain trusted code and prohibit reinstalling either peer under a reused identity. A reader can resolve either direction of a pair and see the original orientation. Ledger text, even the symbol, is only a display hint. The client must render it as text.
* A controller or a delegated administrator refreshes one page at a time. Every accepted page is bracketed by matching pool record numbers, the append-only Rechain index. An ownership change must advance it. The catalog persists a private cursor, restarts on a changed revision, rejects late callbacks against a generation number, then publishes the whole replacement in one commit. A stale snapshot stays readable with its observation time and revision. A position page can be pinned to that revision. If two positions switch owners during a crawl, the older first row cannot appear next to a newer second row. An exact multiple of the page size needs a final empty page.
* Each signed user can follow or hide a known pool. A checked removal consults that pool for the caller's positions and only applies if no newer local preference intervened. Hiding or removing never touches a position. Check authoritative pool state again before any action.
* The controller or a delegated administrator pulls a contiguous prefix of immutable, public fill projections. Sequence numbers start at one per pool. Only a successful batch commit affects volume. A failed or overlapping import is safe to retry. An exporter saves each row under (pool, sequence) before asking the controller to mark it saved. A repeated mark succeeds. Marking a gap or future fill fails. The archive stays public. Totals use token atoms with independent scales per ledger, never a sum across assets or a fiat estimate.
* A controller or a delegated administrator must keep calling refresh and ingest. There is no timer guarantee. Failed calls leave the previous published state usable. Continuous pool writes can starve a multi-page scan. The models assume a quiet window for progress and check safety without fairness. An operator must budget cycles, request rates, storage, and the lifetime of pinned peers before public rollout.

## Recover a missing position

Use the [read-only discovery client](DISCOVERY.md) when a pool is absent, a transfer is newer than the index, or the same pair has been recreated. It confirms the current listing by pair and preserves a separate lookup by historical creation number. A refresh by a controller is unnecessary for this path.

## Wallet previews

[Wallet consent](CONSENT.md) documents both Candid endpoints, the signed Wire payload and full examples. Discovery lists ICRC-10 and ICRC-21. The service previews only the signing user’s own preference updates and never delegates to a wallet origin.

## Client contract

See the [operator contract](OPERATIONS.md) for role changes, version and cycle reads, and recovery after an upgrade. The installed image uses the RSX unit constructor. Use its generated Wire client for the following methods. The column of permissions is enforced on the catalog. Pool methods retain their own separate guards.

| Method | Who | Meaning |
|---|---|---|
| `register(pool, registry)` | Controller | Verify identity and ICRC-1 names, symbols and decimals. A duplicate active pair and tier in either direction is refused. Registering does not publish an ownership snapshot. |
| `pools(after, limit)` | Public | Up to 64 registered pool principals in principal order, strictly after the optional cursor. Includes retired pools. |
| `get_pool(a, b, fee_ppm)` | Public | The cached active pool in either direction. A miss can also mean the controller has yet to register a pool. Verify with the registry before offering creation. |
| `metadata(pool)` | Public | Pair, tier, spacing, active liquidity, square root price, tick, cached fees, mode, order policy, retirement status and freshness. A known retired pool stays addressable for recovery. |
| `refresh(pool, limit)` | Controller or administrator | Read one page of 1–8 positions. Accepted pages return true. Continue while the resulting cursor is positive. Repeat later on false. |
| `get_user_pools(owner)` | Public | All visible registered pools, up to 128. Uses published positions and the owner's preferences. |
| `owner_pools_page(owner, after, limit)` | Public | Read 1–64 catalog entries in catalog principal order per request. Returns `owner`, visible `pools`, number `examined` and an optional `next` cursor. |
| `positions(pool, owner, revision, after, limit)` | Public | Up to 32 positions strictly after the ID. Supply the published revision. A stale revision yields no value. An empty page for that revision is a present empty vector. |
| `follow(pool, show)` | Signed user | True pins this pool. False hides it, even with live positions. No owner argument. |
| `remove_if_empty(pool)` | Signed user | Check the caller's ownership on the pool, then suppress an empty membership until a newer snapshot contains the owner. Each owner and pool can start one check per minute. A later preference supersedes the pending check. |
| `ingest(pool, limit)` | Controller or administrator | Import 1–8 records or record that the feed is caught up. Compare the last locally saved row against its source before appending. The comparison cannot prove that a reinstalled source retained all earlier history. |
| `fill_capacity(pool)` | Public | [Fill storage](GROWTH.md) for a registered pool, observed backlog and remaining shared and protected allowances. |
| `totals(pool)` | Public | Count, most recently observed source count, observation time, saved prefix and lifetime input, output and fee per asset. Inputs include the swap fee. Outputs are gross. |
| `activity(pool, after, limit)` | Public | Up to 100 archived fills in ascending sequence order, starting strictly after the cursor. |
| `pending(pool, limit)` | Public | Oldest unacknowledged first. Absent limit means 100. Zero returns no rows. |
| `acknowledge(pool, sequence)` | Controller | Mark the next saved row. Positive repeats are harmless. Zero, gaps and missing rows fail. |

Use `owner_pools_page` with a signed owner's principal and an absent cursor. Pass back `next` unchanged until it is absent. A page may be empty even when later pages contain holdings. A present cursor is exclusive and is the last key examined, including hidden pools. Anonymous and management principals as owner or cursor, zero limits and limits above 64 give no value. A valid walk past the end returns an empty page with zero examined. Preferences and registrations can change between calls. Restart if the collected list differs from a final `get_user_pools` observation. For ownership or exits consult the [authoritative discovery flow](DISCOVERY.md) even when no pool appears here.

Read `published` from the directory and pass it unchanged on every ownership page. If it is absent, indexing has not completed. The `records` field identifies the observation of the market, `high_water` is the highest Rechain record number seen through finished catalog work, and `dirty` flags a missing or known-stale ownership snapshot. A clean snapshot can still be older than the live pool. The timestamps `labels_at`, `observed_at` and `published_at` use IC nanoseconds. Token labels are sampled once at registration. Consult the ICRC ledger and pool before a financial action. The square root price is a Q64.96 integer. Combine limbs from least to most significant. Position liquidity combines `liquidity_low + 2^64 × liquidity_high`. Keep exact integer arithmetic throughout.

The archive contains public fill facts only. Look up private per-leg payment state, including block zero and dust, through the signing user's pool operation. A catalog ack means the configured exporter claims to have persisted the row. It conveys no evidence about ledger settlement or the independent Reactor consumer. The exporter must deduplicate saved rows even when its own acknowledgement call times out.

## Verification

[Snapshot](proof/Snapshot.tla) models two positions changing hands during a two-page crawl. [Feed](proof/Feed.tla) models two ordered fills, an untrusted source, a delayed record, duplicate imports and saved receipts. [LateReply](proof/LateReply.tla) uses the RSX Rechain, ICCall and ICRules models to cover an ownership change, a slow final response, a competing publication, a lost reply and callback rollback. [RecoveryLookup](proof/RecoveryLookup.tla) models a stale catalog, a concurrent transfer, retirement and a second deployment on the same pair. [CatalogPolicy](proof/CatalogPolicy.tla) checks authorization and revocation when a caller is removed and later added again. [Consent](proof/Consent.tla) checks the selected account and immutable preview. [Growth](proof/Growth.tla) checks shared row admission against competing callbacks. Eight controls deliberately accept a mixed page, count a repeated sequence, publish a late callback, trust a stale routing hint, use an obsolete grant, preview for a different account, reserve a real removal check or overfill the shared extension. They must each violate their named invariant. These finite checks exclude consensus, decoder correctness, resource availability and arbitrary schedules beyond the stated bounds.

[Native tests](src/directory/tests.rs) cover stale revisions and callbacks, malformed batches, rejected identities, accounting overflow, bounded pages and preference races. The [PocketIC scenario](test/rehearse.mjs) installs a pool and two ICRC ledger fixtures, submits simultaneous refresh and ingest requests, transfers an indexed position mid-scan and exports opposite-direction fills with a partial trade. A same-image KEEP rehearsal preserves an unfinished scan, an older complete snapshot, visibility and an unsaved fill. The [registry scenario](test/registry.mjs) registers an actual zero-liquidity activation and reads its retirement after refresh. The [direct recovery scenario](test/discovery.mjs) retains two LPs through retirement, recreates the same pair on a new pool and recovers the original position through the old creation ID without a catalog refresh. Each scenario checks installed peer hashes. The [administrator rehearsal](test/operators.mjs) verifies role changes, a revocation during refresh, public monitoring and KEEP retention. [Migration and rollback tests](OPERATIONS.md) cover one pinned predecessor. The finite and installed checks do not prove correspondence for all Rust executions.

Use the project's locked toolchain, CDK RSX 0.1.5, Node 24, Python, Java, TLC 1.7.4, WABT (`wat2wasm`) and PocketIC. Review the [verification commands](proof/verification.toml) and imported local helpers before running them. Build the [ledger fixture](../../peers/ledger/README.md), pool and [registry](../registry/README.md) first. Use trusted peer build manifests and their matching source snapshots. Set `TLC_JAR`, `POCKET_IC_BIN`, `RANGESWAP_POOL_DIR` and `RANGESWAP_REGISTRY_DIR` to absolute paths. Those directories select the builds containing each peer manifest and generated Wire client. Set `RANGESWAP_FIXTURE_POOL_DIR` to a separate verified pool with the `local-fixtures` feature when the main pool omits direct setup. The legacy direct tests use that fixture. Registry, consent and discovery tests exercise the main pool through activation. The default local fixtures use the pool in `target/expanded7` and the registry in `target/index/lookup-peer/build` beneath the parent project.

Run from this directory. The proof paths must be fresh. Populate the parent and registry test dependencies as well if starting from a clean checkout.

```sh
export CARGO_TARGET_DIR="$PWD/../../target/index"
npm ci --prefix test --ignore-scripts
cdk-rsx verify "$RANGESWAP_POOL_DIR/rangeswap.manifest.json"
cdk-rsx verify "$RANGESWAP_REGISTRY_DIR/registry.manifest.json"
cdk-rsx verify "${RANGESWAP_FIXTURE_POOL_DIR:-$RANGESWAP_POOL_DIR}/rangeswap.manifest.json"
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$CARGO_TARGET_DIR/models"
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$CARGO_TARGET_DIR/run"
cdk-rsx verify "$CARGO_TARGET_DIR/run/build/catalog.manifest.json"
```

## Operating limits

This version bounds the catalog at 128 pools, including retired generations, 65,536 caller and pool preferences, 10,000 indexed positions per pool, and [5,161,536 total fills](GROWTH.md). Each pool keeps its first 32,768 slots. The catalog shares another 967,232 slots across all pools, with a per-source limit of 1,000,000. Those are storage admission limits. They do not predict throughput or change the pool's own limits. Rejecting new entries preserves earlier data. Preferences may fill under sustained abuse. Provision capacity and constrain public request rates before deployment. Approved code, protected controllers, a storage growth and archival plan, recovery from lost or inconsistent sources, cycle monitoring, and independent security review remain operational requirements. No public deployment or measured production load is implied.
