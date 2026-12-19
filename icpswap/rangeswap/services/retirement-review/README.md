# Review retired pools before any disposal decision

**Clearance is always denied.** [The operator report](target/operator.md) shows a verified two-creation retirement. The first pool is empty. The second retains 3 available atoms of dust, a 90-atom reserved withdrawal and a separate 77-atom staging return. Both transfers reached their ledgers despite lost replies. Keep both original IDs reachable. Investigate the two receipts separately.

The original [ICPSwap validator](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapFactoryValidator.mo#L16-L35) checks the governance caller and membership of every submitted principal in the removed list. It accepts an empty list and repeated IDs. [The original clear operation](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapFactory.mo#L560-L564) adds the fee receiver as controller and deletes entries. The [RangeSwap J22 design](../../../SPEC.md#9-operate-the-service) retains the original registry records and owner recovery paths. This local TypeScript reader implements a stricter preflight. There is no clearance command, transfer of control, registry write, refund, retry, sweep or cycle recycling.

## Run a review

Use Node 24 and a private, authenticated local adapter. The [installed example](scenario.mjs) builds two separate groups of clients. Fixture setup creates the market and test obligations. The reader receives only queries, a management status reader, the trusted clock and read access to selected encrypted copies. Run this scenario only in a fresh disposable PocketIC instance.

1. Choose a reviewed set of 1–8 distinct retired creations. Pin the original pool, creator, ordered ledger principals, tier in parts per million and tick spacing from your creation records. Use canonical principal text. Neither pair-based discovery nor a replacement pool can supply an old creation. Obtain the expected current pool canister version and book revision from an independent controller reading of `operator_health`. Preserve them as BigInt. The registry's `pool_profile` accepts active pools only.
2. Pin the original registry, configured governance principal, network root key SHA-256, registry `service_info.ic_version` as BigInt and `metadata.changes` as a number. The reviewer must sign as governance. To check a specific governance batch, provide its positive BigInt `batchId` and every target in original order. The reader checks the saved caller, retirement operation, earlier proposal versions, exact targets and all applied states. Without an ID the reader checks only the supplied creations, which may span batches or individual retirements. That mode makes no assertion about completeness of any command.
3. Set `maxAgeMs` for the whole review and `maxBackupAgeMs` for each copy. Both are positive integer milliseconds. Choose `maxPages` from 1 to 512 per scan per pool. Set the [cycle policy](../operations/README.md) with positive BigInt fields `days`, `exitReserve`, `perPending`, `trades` and `perTrade`. These inputs are workload assumptions. A retired market remains restricted even if its reserve is met.
4. Provide a sealed [history copy](../backup/README.md) per original ID with an independently retained receipt, verified image, network root key and read-only vault. Run the [typed review](review.mts) and render its [Markdown](report.mts) in a private operator workspace. Keep owner data and credentials out of the plan. Copies and query clients belong in the separate client object.

```ts
import {batchClearRemovedPoolValidate, type Clients, type Plan} from './review.mts';
import {markdown} from './report.mts';

export async function inspect(plan: Plan, clients: Clients) {
  const report = await batchClearRemovedPoolValidate(plan, clients);
  return {report, operatorView: markdown(report)};
}
```

| Result | Operator response |
|---|---|
| `membership: 'denied'` | Discard the whole sample. The reason and optional zero-based target index identify the failed check. The report numbers targets from one. Correct the cause and reread the entire batch. |
| `membership: 'verified'`, `complete: false` | Registry membership was observed. Treat any missing inventory, return journal, reserve or current backup as unknown. See the [bounded scan example](target/needs-review.md). |
| `complete: true` | All diagnostic sources were available within the review window. Claims and shortfalls can still exist. Review every row, including [reserve gaps](target/reserve.md). |
| `canClear: false` | Applies to every outcome. The installed pool itself always denies clearance. A missing or unexpected clearance bit invalidates that inventory. |

If a payment is held, use the [owner refund and receipt workflow](../refunds/README.md) on the original pool. Confirm each uncertain effect with the ledger. Only the owner can approve a new withdrawal or staging return. Dust already belongs to available credit. Protocol amounts are part of market inventory. Do not double-count either. Inspect any freeze, failed dispatch, pending Takt work, physical callbacks and Reactor backlog separately. Escalate a reserve gap for a governance funding decision. The reader never submits one.

## Evidence and bounds

- The [registry](target/registry.json) and [pool](target/pool.json) are pinned to guarded9-main and candidate9. Generated method types limit the reader to queries. Scope each client to one authenticated governance identity, pool or registry, root key digest and verified deployment digest. A registry adapter requires independent confirmation of the installed code. An ordinary metadata query cannot attest to its own module. For every pool the reader checks the actual running image, canister version and exact two management controllers, governance and registry.
- Each query returns `{pool, at, value}` with the original canonical endpoint text, trusted observation time in integer milliseconds and a generated Wire reply. Status uses the same source and clock plus the management fields defined in [PoolClient](review.mts). The management status read uses update transport. Supply uncached reads and enforce deadlines on transport and storage. The reader checks the full list before any private pool read. It checks every pool and the registry again at the end. Any observed authority or version drift invalidates the batch. The interval is non-atomic. Ordinary responses depend on the trusted adapter and fresh signing context.
- [Retirement inventory](../refunds/inventory.mjs) walks 16 rows per page plus one final header check. The reader compares the independent open request index in pages of 16. The separate [return journal](../../AUDIT.md#scope-of-the-chain) walks 32 physical slots at a time through the 128 foreign slots and all allocated pair slots. An empty page may precede an open return. A budget shortfall or inconsistent cursor withholds the affected total. History verification consumes at most eight actions per page. The fixed budget deliberately leaves larger scans incomplete. Use the individual tools for larger investigations.
- The [lifecycle monitor](../lifecycle/README.md) checks cycle and limits data and verifies selected history from the certified tip back to genesis. The reserve covers idle burn for the chosen days, an exit floor and a contingency per pending book operation. Separately budget uncertain staged returns and other recovery work. Certified history covers the local book. It cannot establish current ledger balances, late deposits to unregistered subaccounts, the independent return store, final settlement, acknowledged migration, residual ownership or restoration of all live state. These remain open obligations even on an empty pool.

## Reproduce the local checks

Review [the proof plan](proof/verification.toml), [model](proof/RetirementReview.tla), [unit tests](review.test.mjs), [installed scenario](scenario.mjs) and [pinned support files](proof/dependencies.sha256) before executing. Use CDK RSX 0.1.5, Java 21, TLA+ 1.7.4, Node 24 and PocketIC 16.1.0. Have the two verified build directories and the fixture ledger available at the paths in the checksum list. The parent test, registry test, backup and refund clients need their own locked dependencies installed with lifecycle scripts disabled. Set absolute `TLC_JAR` and `POCKET_IC_BIN` paths. From this folder run

```sh
set -eu
mkdir -p target/tmp
export TMPDIR="$PWD/target/tmp"
run=$(mktemp -d "$PWD/target/run.XXXXXXXX")
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$run/design"
sha256sum --check proof/dependencies.sha256
cdk-rsx verify ../../target/registry/guarded9-main/build/registry.manifest.json
cdk-rsx verify ../../target/candidate9/rangeswap.manifest.json
npm ci --ignore-scripts --no-audit --no-fund
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$run/checked"
```

The test refreshes the example reports in this folder's `target` directory. The [design check](target/design2/report.json) reached eight witnesses across 144 states after the first witness exposed an unreachable model step. All five deliberate faults violated the intended invariant. The [final proof run](target/checked/report.json) reran the model, mutants, dependency pins, strict TypeScript check, [seven unit tests](target/checked/units.log) and [installed exercise](target/checked/installed.json). The latter runs as a custom check against prebuilt images. It confirms the two real transfers, unchanged balances and versions after inspection, refusal of active, unknown, misordered and incomplete targets, expiry during a review, invalid backups and a controller change during the second pool's scan. The model abstracts two targets and trusted observations. It leaves universal implementation correspondence and progress unresolved.
