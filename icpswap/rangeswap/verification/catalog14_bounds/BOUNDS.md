# Catalog arithmetic at 128 generations

The [catalog design](../catalog14/README.md) raises the retained pool count from 64 to 128. [Catalog.smt2](Catalog.smt2) checks the resulting storage and query bounds. These are admission and encoding limits. They do not predict request throughput or prove production memory headroom.

| Retained item | Original | Expanded |
|---|---:|---:|
| Pool principals, including retired generations | 64 | 128 |
| Independent fill prefix for each pool | 32,768 | 32,768 |
| Total protected fill slots | 2,097,152 | 4,194,304 |
| Additional slots shared across the catalog | 967,232 | 967,232 |
| Maximum fills from one pool | 1,000,000 | 1,000,000 |
| Maximum retained fills across all pools | 3,064,384 | **5,161,536** |
| Published position rows | 640,000 | 1,280,000 |
| Simultaneous staging rows | 640,000 | 1,280,000 |
| Preference keys across the entire catalog | 65,536 | 65,536 |

## Preserving the fill prefix

For each retained archive of length x, charge `min(x, 32,768)` to its own prefix and `max(x − 32,768, 0)` to the shared budget. Unregistered pools have empty archives. An archived or retired generation continues to consume its own allocation. A newly registered principal starts with an empty map.

The [directory](../../services/index/src/directory/mod.rs) recomputes shared usage from the retained map lengths. If e is the sum of *other* pools' shared charges, the currently available space for this pool is

```text
own remaining      = max(32,768 − x, 0)
shared remaining   = 967,232 − e − max(x − 32,768, 0)
room               = own remaining + shared remaining
                   = 1,000,000 − x − e
```

This equality holds on both sides of the protected prefix. It also bounds the one-pool total by 1,000,000. The sum of the retained lengths can never exceed `128 × 32,768 + 967,232`. One fully busy pool and 127 pools with exactly their own prefixes reach that bound. The extra 64 pools add 2,097,152 protected slots. No earlier pool's room changes merely because a new empty principal is registered. An operator must avoid summing individual room reports because they share the same unused extension.

The [collector](../../services/index/src/lib.rs) reads at most eight rows after verifying the source boundary. Import rechecks room on the committing turn. Suppose a pool has two protected slots left and six shared slots appear free. Another pool spends five while this page is in flight. The original eight-row page must be refused as a unit. A new read can now fit three if the other state has not changed. The Z3 argument assumes the admitted sequence is contiguous, the old boundary still matches, the observation does not regress and the directory commits atomically. [Growth.tla](../../services/index/proof/Growth.tla) separately models the race.

Export acknowledgement advances the saved prefix without freeing storage. A saved sequence may repeat. A gap or a sequence beyond the retained length cannot advance the prefix. Each volume component accumulates at most one u64 per accepted fill. Even 1,000,000 maximal values amount to 18,446,744,073,709,551,615,000,000, below u128::MAX. This is a per-asset arithmetic check. It conveys no exchange rate or cross-token valuation.

## Position and preference pressure

A published map holds up to 10,000 rows. The [staging map](../../services/index/src/directory/memory/v1.rs) can simultaneously hold another 10,000. For a restart, first clear the obsolete staging state. For a continuation, include every staged row when checking the candidate size. Publication transfers the new map into the visible slot. No third persisted copy is needed. A successful page can retire a full old map, so inter-canister page width alone does not bound the cost of dropping old entries.

At eight rows per call, a stable 10,000-position source needs 1,250 full pages and one final empty page. A full pass over 128 such sources takes 160,128 successful refresh calls. Populating all fill slots in full batches takes 645,192 successful eight-row imports in the evenly divisible example above. These counts exclude retries, competing callbacks, smaller batches, permission changes and changing pool revisions. A busy pool can trigger repeated restarts.

Each preference key is a distinct (owner, pool) pair. Existing keys can be updated at capacity subject to the version guard. A fresh key then fails admission. At 128 keys per owner the 65,536 entries cover only 512 such owners. This is a shared allowance with no per-owner reservation. Hiding a pool has no effect on position or fill retention.

## Wire sizes for owner discovery

The pinned RSX typed interface uses a one-byte empty extension, with no named-method frame header. A maximum-width principal has one length byte and 29 raw bytes. The vector count takes one byte through 127 elements and two at 128. Tags and u8 values each take one byte. [Local codec probes](target/widths.log) round-tripped equivalent fixed tuples against the catalog's compiled IC Wire 0.34.10 and RSX Wire 0.1.5 dependencies.

| Payload | Maximum bytes |
|---|---:|
| `get_user_pools` reply, 127 principals | 3,812 |
| `get_user_pools` reply, 128 principals | **3,843** |
| `pools` reply, 64 principals | 1,922 |
| `owner_pools_page` request with owner, cursor and limit | 63 |
| Present owner page, 64 matches and continuation | **1,985** |
| Present owner page, 64 matches and no continuation | 1,955 |
| Present owner page, empty with continuation | 65 |
| Present owner page, empty without continuation | 35 |
| Absent owner page | 2 |

The maximum page reply charges one extension byte, one option tag, 30 owner bytes, a one-byte vector count, 64 × 30 pool bytes, one examined-count byte and a 31-byte optional continuation. All are well below the default 2 MiB response allowance. The public pool listing clamps limits to 64. The paged owner query requires a valid owner, a valid cursor if supplied and a limit of 1 through 64. The cursor denotes the last *examined* principal. At most 64 keys incur visibility checks. A single additional key lookup determines whether more keys remain. A valid page can have no visible pools and still indicate continuation. With stable membership and 128 physical keys, two width-64 scans cover all keys. For a fresh view after changes, restart from the beginning. [Pages.tla](../catalog14/proof/Pages.tla) checks ordering and continuation.

## Storage estimates and memory policy

The [existing catalog artifact](../../target/index/catalog-growth-v1/build/catalog.memory.json) and pinned RSX 0.1.5 platform profile use Wasm64, 65,536-byte pages, a 31,522,816-byte initial floor and a shared address limit of 6,442,450,944 bytes (6 GiB). Store, SDK runtime and transient allocations share that address space. The [previous 64-pool local trial](../../services/index/GROWTH.md) measured 556,859,392 heap bytes at 3,064,384 fills without a full position or preference population. It does not measure the new combined workload.

The 64-bit estimates use [the retained DTO fields](../../services/index/src/directory/memory/v1.rs), the [public FillRecord](../../services/index/src/peers.rs), 30-byte Principals, 24-byte map and string handles, 16-byte u128 alignment and the pinned Rust nightly 2026-10-15. The [native layout probe](target/layout-summary.log) mirrors the repr(C) fields using a transparent Principal wrapper and standard containers. Nyxus maps and strings wrap those containers with a zero-size allocator. Recheck real layouts if the compiler, target, SDK or stored types change.

| Item | Maximum entries | Key + value bytes | Leaf / internal node bytes | Class strides | Span bytes |
|---|---:|---:|---:|---:|---:|
| Fill | 5,161,536 | 8 + 56 | 720 / 816 | 768 / 832 | 2,048 |
| Position, both maps | 2,560,000 | 40 + 112 | 1,688 / 1,784 | 1,792 / 1,792 | 4,096 |
| Preference | 65,536 | 60 + 32 | 1,024 / 1,120 | 1,024 / 1,152 | 4,096 |
| Pool, including handles | 128 | 30 + 640 | 7,392 / 7,488 | 7,680 / 7,680 | 8,192 |

For m independent B-trees with n entries, let T be total nodes and I internal nodes. The Rust `alloc/src/collections/btree/{map,node}.rs` invariants imply `5(T − m) ≤ n ≤ 11T` at rest, allowing an empty root. Internal roots have at least two children. Every other internal node has at least six. A nonempty tree with T nodes has T − 1 edges. Summing yields `6I ≤ T + 3m`. Apply this separately to 128 fill maps, 256 position maps, one preference map and one pool map.

| Map family | Nodes at most | Internal at most | Class charge in bytes | Separately charged spans in bytes |
|---|---:|---:|---:|---:|
| Fills | 1,032,435 | 172,136 | 803,926,784 | 2,114,426,880 |
| Positions | 512,256 | 85,504 | 917,962,752 | 2,098,200,576 |
| Preferences | 13,108 | 2,185 | 13,702,272 | 53,690,368 |
| Pools | 26 | 4 | 199,680 | 212,992 |
| Ledger label buffers | | | 40,960 | 196,608 |
| **Directory total** | | | **1,735,832,448** | **4,266,727,424** |

The aligned key and value payload plus labels is at most **725,614,336 bytes**. The larger figures in the table already incorporate that payload. Use each estimate separately. Class charge accounts for unused capacity inside nodes according to `small_class` and `stride` in `cdk-rsx-platform-0.1.5/src/transient.rs`. The last column charges a complete `span_bytes` slab to every live node even where multiple nodes actually share one. Each pool retains two ledger names of at most 128 bytes and two symbols of at most 32 bytes. Nyxus constructs the strings from exact-length slices. The span estimate uses two 512-byte and two 256-byte slabs per pool.

Subtracting the largest span estimate and initial floor from the shared address limit leaves 2,144,200,704 bytes **before unmodeled costs**. This subtraction is arithmetic only. It cannot certify free memory. Pages may retain holes and metadata, runtime or Store roots, transient responses, upgrades, in-flight work, pending allocations or freed memory. Active node bounds hold at quiescent map boundaries. Allocator behavior between those boundaries and peak retained pages require separate measurements.

[Operator policy changes](../../services/index/src/operators.rs) use a separate append-only revision map. Its only arithmetic cap is the u64 revision guard. At r retained changes the 64-bit key and value total is 296r bytes. The node estimate is at most `floor(r/5) + 1` nodes with a maximum class stride of 3,584 and span of 8,192 bytes each. A count fitting in u64 can still exceed the entire Wasm profile. Track this history separately when setting a safe operating margin. The fixed directory limits do not include it.

## Local checks and release gates

From this directory with Z3 4.15.4 installed locally, run

```sh
mkdir -p target
z3 Catalog.smt2 > target/bounds.log
```

The [checked output](target/bounds.log) has 16 `unsat` counterexample searches S01–S16, seven `sat` arithmetic witnesses W01–W07 and twelve `sat` controls C01–C12. Every result must appear in order without errors or unknown results. These are integer and layout checks conditional on the cited invariants. The witnesses show arithmetic consistency and do not imply simultaneous saturation on a running IC instance.

For local release qualification, measure a 10,000-row publication and a late restart with a second full map. Exercise preference exhaustion and existing-key updates while reading owner pages on both sides of the 64th key. Rehearse KEEP with previously saved and unsaved rows. After a 65th pool is admitted, do not assume an older 64-pool binary can interpret the widened counts. Confirm a compatible recovery path that preserves the additional generation. Retain the authoritative pool when the catalog fills. No mainnet run or full-capacity installation is claimed by this calculation.
