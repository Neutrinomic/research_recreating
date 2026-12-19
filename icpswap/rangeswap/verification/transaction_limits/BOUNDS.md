# J20 completion index bounds

The [export contract](../transactions/CONTRACT.md) separates terminal transaction delivery from the pool's financial decisions. [Completion.tla](proof/Completion.tla) checks the ordering and exact membership of small indexes. [Limits.smt2](Limits.smt2) checks count preservation for arbitrary legal sizes, sparse acknowledgement ranks, Wire size and storage arithmetic. The [authorization model](../transactions/proof/Transactions.tla) and [snapshot model](../transactions_projection/proof/Projection.tla) address other parts of the contract.

## What the counters mean

At KEEP let `N` be the retained row count and `M = N − pending.len()` the number of already settled rows. Rows are numbered from zero in storage. Transaction IDs are the physical slot plus one. The index reserves sequence numbers 1 through M in admission order for those M historical completions. It cannot infer their actual completion times. Every later first settlement extends the suffix in the order it commits.

| Symbol | Stored or derived quantity |
|---|---|
| n, c | Total physical rows and total completed rows. Initially N and M |
| s, i | Old physical rows scanned and reserved sequence numbers populated |
| l | Old unscanned rows that completed after KEEP and already have suffix entries |
| a, p | Total acknowledged and number of entries in the export pending map |
| v | Visible end. Equal to i until s reaches N, then c |

The [queue](../../src/book/transactions/mod.rs) always has two populated sequence ranges, `1..=i` and `M+1..=c`. Both can be empty. Every ID in the first range corresponds to an old settlement seen by the scanner. All IDs in the second range remain hidden until the entire historical prefix has been inspected. Ordinary trades, withdrawals and ledger replies do not wait for this scanner.

```text
0 ≤ M ≤ N ≤ n ≤ 1,206,608        M ≤ c ≤ n
0 ≤ i ≤ min(s,M)                 s ≤ N
0 ≤ l ≤ c − M                    0 ≤ a ≤ v
old unscanned unresolved         = (N − s) − (M − i) − l ≥ 0
other unresolved                 = (s − i) + (n − N) − (c − M − l) ≥ 0
archive entries                  = i + c − M
export pending map entries p     = i + c − M − a
public pending count             = c − a = p + (M − i)
visible pending entries          = v − a
```

For example, take three retained slots with the first and third settled. The scanner sees the first slot and a fourth, new transaction settles. The middle retained slot then settles too. Until the rest of the scan, only sequence 1 is visible. The final transaction IDs in sequence order are 1, 3, 4, 2. Acknowledging sequences 2 and 3 leaves 1 and 4 pending. Neither replay nor a later trade can change the archived records.

* A physical batch contains b old settled slots, m marked slots and u unresolved slots. Advance s by b + m + u, add b to i and p, and remove m from l. At s = N the inequalities force i = M and l = 0. A new settlement of an unscanned old row increases l. Any new settlement increases c and p together.
* Validate the complete echo before a write. If d distinct currently pending visible IDs are echoed, add d to a and subtract d from p. Exact duplicates and retries contribute zero extra removals. For a surviving pending ID at rank r, the new rank is r minus the number of lower IDs removed. The sequence stays fixed. Pending reads start at the oldest unacknowledged visible ID. Archive reads use a strict sequence cursor with a guard before adding one, including for `u32::MAX`.
* The [old monitor](../../src/book/monitor.rs) only updates membership when a leg changes state. New slots start empty and admitted rows always have a nonzero decision. Funding still marked PENDING has an unresolved inbound leg. Under these assumptions a decision change alone cannot make pending membership stale. [Row::settled](../../src/book/memory/v1.rs) requires a final decision and no reserved, sent, fee-held or disputed leg. A denied funding with a released leg can close. A disputed payout cannot. State 3 is a presentation of a sent call and is never a stored leg value.

The count proof assumes irreversible settlement, one immutable physical row per admitted request and unique index insertions. It covers booked requests including renewals. Control changes, protocol discharge, staging and foreign-token recovery use separate paths. At most **12,067** successful full-width scan calls cover the entire old book, with at most eight rows in the last call at maximum capacity. Zero-width scans and paused or failed calls contribute no progress. The models assume no fairness or deployment deadline.

## Financial headroom

The [existing renewal calculation](../renewals/BOUNDS.md) allows 1,000,000 ordinary rows, 10,000 live position exits, 65,536 protected withdrawals and 131,072 renewal rows. A 32-bit ID covers all 1,206,608 slots. Even a cursor increment of 100 or the monitor's packed two-bit leg selector fits. The original maximum of 4,524,288 Rechain records already spends the entire conservative 13,572,864,000-byte allowance at 3,000 bytes each. Indexing and acknowledgements must add **zero** records to that journal. One extra record would exceed the proof allowance at the full arithmetic boundary.

## Wire envelope

The [DTOs](../../src/book/transactions/projection.rs) use fixed-width scalars and bounded vectors in the projection. For IC Wire 0.34.10 through RSX 0.1.5, the largest Postcard widths are one byte per boolean, option tag or u8, five per i32 or u32 and ten per u64. A principal has up to 29 bytes plus its count. Every vector count in these examples is below 128 and occupies one byte. Let each optional value be present even when the combination cannot arise in a real transaction.

| Component | Maximum encoded bytes |
|---|---:|
| TransferLeg including a 24-byte memo and block | 89 |
| CommitMarket including three price limbs and two active limbs | 67 |
| LpCommit including both token pairs | 210 |
| LpDetail including LpCommit | 350 |
| Detail including all three legs, a 32-byte subaccount and both options | 868 |
| Transaction with sequence and physical ID | 878 |
| State | 136 |

Typed SDK methods call `evolve::decode_payload` and `evolve::with_encoded_payload` in `cdk-rsx-0.1.5/src/wasm.rs`. Each top-level payload adds a one-byte empty extension. These calls omit the separate 11-byte named method header. The [native codec test](../../src/book/transactions/projection/codec.rs) constructs all maximum-width fields and checks the same numbers.

| Typed payload | Bytes | Expected behavior |
|---|---:|---|
| Page of 100 | 87,938 | Fits the default 2 MiB response limit |
| Echo of 100 | 87,842 | Fits the 96 KiB request limit, subject to complete validation |
| Echo of 101 | 88,720 | Fits the byte limit, rejected by the count guard |
| Echo of 112 at maximum width | 98,378 | Exceeds 98,304 bytes, fails Wire decoding |

Real requests with narrower fields can fit more rows in the byte envelope. The count guard remains necessary for all echoes. The arithmetic assumes valid field lengths produced by the service. It does not bound arbitrary hostile inputs by the canonical echo size or claim anything about signatures, transport envelopes, cycle cost or Wasm execution limits.

## Incremental storage

Three slot indexes use keys of four bytes. The two sequence maps store four-byte values and the temporary marker map stores one-byte values. A market snapshot uses at most 64 bytes and an LP snapshot at most 112, checked at compile time. Counting all five keys and values for every admitted slot costs at most **247,354,640 bytes** at 205 bytes per slot. This deliberately charges LP values to non-LP operations and snapshots to legacy rows.

A larger bound includes space reserved *within* live B-tree nodes. RSX 0.1.5 `cdk-rsx-collections/src/nyxus/collections.rs` stores a `BTreeMap<K,V,Nyxus>`. The pinned Rust nightly 2026-10-15 `alloc/src/collections/btree/{map,node}.rs` requires at least five entries in every non-root node at rest. For T total nodes and I internal nodes, `5(T − 1) ≤ n`. When there are any internal nodes, the root has at least two children and each remaining internal node has at least six. Hence `2 + 6(I − 1) ≤ T − 1`. Each map therefore needs at most 241,322 nodes, of which at most 40,220 are internal.

The following conditional estimate uses 64-bit pointers, 11 keys and 11 values per node, a parent pointer and two u16 fields. Internal nodes also hold 12 child pointers. Local `rustc -Zprint-type-sizes` on native maps with these key and value sizes and alignments gives the layout column. The other columns follow `small_class`, `stride` and `span_bytes` in `cdk-rsx-platform-0.1.5/src/transient.rs`. Each cell lists leaf and internal sizes in bytes.

| Map value | Node layout | Class stride | Slab span |
|---|---:|---:|---:|
| u32, two maps | 104 / 200 | 104 / 208 | 256 / 512 |
| u8 marker | 72 / 168 | 72 / 176 | 256 / 512 |
| 64-byte market | 768 / 864 | 768 / 896 | 2,048 / 2,048 |
| 112-byte LP | 1,296 / 1,392 | 1,408 / 1,408 | 4,096 / 4,096 |

The sum of active node class strides is at most **610,383,632 bytes**. Charging a whole slab to each live node, including nodes sharing a slab, gives **1,698,906,624 bytes**. These alternatives already include the map contents. Do not add them together. Both estimates depend on the pinned structures and allocator. They exclude map roots, counters, unused space between slabs, page metadata, free retained pages, transient allocations, the other pool data, upgrades and journal storage. A release capacity claim would also require actual Wasm high-water, upgrade and cycle measurements. No full-size pool or mainnet execution is implied.

## Local verification

From this directory, use the pinned CLI, an already verified local TLC 1.7.4 jar via `TLC_JAR`, and Z3 4.15.4. Choose a fresh report directory for a repeat run.

```sh
export CARGO_NET_OFFLINE=true
mkdir -p target
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir target/design2
z3 Limits.smt2 > target/bounds.log
```

The [local design report](target/design2/report.json) records 17,792 generated states, 891 distinct states, six witness traces and eleven expected fault detections. The model covers all initial terminal subsets of two historical slots and one possible new admission. Single-slot scans allow interleavings at every physical boundary. Two-echo batches cover distinct IDs, duplicates, partial mismatches, hidden positions and replay. Faults include revealing the tail early, revisiting or leaking a marker, using an unreserved sequence, accepting stale or partial echoes, removing a prefix, charging duplicates, deleting hidden rows and introducing journal debt. The RSX result is design-only. Universal correspondence with the Rust implementation remains unresolved.

The [local Z3 log](target/bounds.log) has 13 `unsat` checks S01–S13, five `sat` witnesses W01–W05 and ten `sat` controls C01–C10. This checks induction over integer counts and conditional arithmetic budgets. Each control exhibits what could break if one of the assumptions or guards were dropped. The finite model separately checks exact slot order and set membership.
