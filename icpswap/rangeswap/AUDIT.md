# Verify the pool’s private history

Use this check to investigate J17 and J18, reconcile an activity record for J20 and rehearse a populated KEEP for J21. It runs in a fresh, single-subnet PocketIC instance with two disposable ICRC ledger fixtures. It never requests mainnet credentials.

## Scope of the chain

The chain covers the pool book. Staging and trusted foreign-token returns have a separate retained journal. A controller needs both `open_obligations` and `recovery_obligations(offset)` to inventory unresolved work. Read the latter in pages of 32 physical slots, skipping closed rows, and restart on a version change. An empty page can have a continuation. A verified Rechain tip alone cannot certify this separate journal or a ledger balance. [Installed checks](test/recovery.mjs) cover this distinction.

## Access and interpretation

Only a **current, authenticated canister controller** can query `history_page(start, size)` or `certified_tip()`. Every request checks the IC caller. There is no caller argument or reusable grant. The controller may fetch 1 to 8 retained actions from a zero-based index. Anyone who loses the role can still have copies obtained while authorized. A wallet should continue using its owner-scoped operation and balance queries.

Pool chain 0 uses the pool canister as source, genesis byte `51` in hex repeated 32 times, and the SDK’s identity contract. The schema, record hook and read hook IDs contain 32 repetitions of `01`, `02` and `03` respectively. The commitment is public and unblinded. The [host guard](src/audit.rs) protects the query. The read hook itself returns original bodies. Never expose this hook through an unguarded query or publish the controller’s pages as an analytics feed. The separate activity projection omits these private action bytes.

The chain authenticates the pool’s accepted decisions. Owner queries also reflect live workflow state. A blocked payment can appear as status 3 while the book still holds a sent payment with its full reservation. A ledger receipt requires its own separate evidence. A valid Rechain certificate alone cannot establish that an external ledger paid someone.

## Repeat the local check

Review [the script](tools/audit/check.py), [its plan](tools/audit/proof/verification.toml), [the installed scenario](test/audit.mjs) and the [ledger fixture](peers/ledger/README.md). Use CDK RSX 0.1.5, the pinned Rust toolchain with the wasm32 target, locally cached locked crates, Python 3.11+, Java 21, Node 24 and the locked test dependencies. Set `TLC_JAR` to the verified TLA+ 1.7.4 JAR and `POCKET_IC_BIN` to PocketIC 16.1.0. From this directory run

```sh
python3 -I -B tools/audit/check.py
```

The first line names the isolated copy under `target/`. The script rebuilds the ledger fixture, runs both design and implementation checks, verifies the exact manifest, rehearses the same-image upgrade, then runs the native replay test. The script creates private snapshots with exclusive writes and removes them on exit. Keep the local work directory private. A snapshot file by itself is insufficient to authenticate history.

| Report in the isolated copy | What to inspect |
|---|---|
| `target/design/report.json` | [SafeAudit](tools/audit/proof/PoolAudit.tla), the three witnesses and both deliberate faults |
| `target/checks/report.json` | Native refusal check, build hash and installed assertions |
| `target/keep.json` | Controller access and prefix continuity before and after KEEP |
| `target/replay.log` | Replayed action and receipt counts for each of the three checkpoints |

## Evidence

A trader requests 4,000 input units. The fill uses 3,015 including the swap fee of 10. The residual is 985. The output ledger commits at block zero and returns unreadable bytes. The refund completes independently. The operator checks both the held output and its later release on matching evidence. Repeated and conflicting requests leave the original record count unchanged.

| Checkpoint | Pool actions | Indexed receipts | Reserved output | Settled |
|---|---:|---:|---:|---|
| Refund complete, output unresolved | 9 | 2 | 2,995 | No |
| Pause recorded, output reconciled | 11 | 3 | 0 | Yes |
| KEEP completed and trading reopened | 12 | 3 | 0 | Yes |

The installed test grants a temporary controller access, revokes it between pages, then checks that the next page and tip are denied. It also checks denial for anonymous and signed noncontrollers, including a delegated pool operator. Both generated clients verify the retained prefix. The next block must reference the pre-upgrade hash.

The verifier uses the IC agent’s certificate checks with PocketIC’s independent clock, subnet key and expected canister. It reconstructs the witness, checks every V3 commitment, index, domain and parent, then compares both tip leaves with the query summary. It rejects altered bodies, wrong parents, skipped blocks, foreign pools, partial prefixes, mismatched witnesses, expired certificates and changed hashes. The native test checks the originals again with the SDK and passes canonical actions through the book’s own decision and apply functions. It compares market values, inventory, account, request and receipt indexes and all payment legs against installed query results. No workflow or ledger call runs during replay.

## Limits

The bounded model explored 24 states with one reader and two commits. It treats certificate and hash equality symbolically. The implementation report does not establish universal correspondence. The installed reader checks a quiescent, nonempty log of at most 64 blocks and aborts on a missing or changing page. A current certificate can cover a lagging tip. Retry the full read after publication in that case.

The local trust root, local clock, fixture ledgers and same-image KEEP are specific to this rehearsal. It does not cover archives, a changed action schema, production controller policy or migration from older disposable prototypes. Before freezing a supported release, retain the exact Wasm, action definitions, reducer, schema and hook IDs, Wire clients and receipts. Rehearse any successor against that baseline and use independently trusted network keys, time and canister identities for external verification.
