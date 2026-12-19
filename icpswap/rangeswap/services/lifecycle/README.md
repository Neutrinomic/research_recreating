# Cycle capacity for backup and retired-pool refunds

Use [getCycleInfo](capacity.mjs) on the operator's machine to check the **original pool** before reviewing a history copy or assisting a retired pool's owners. Both roles share that one cycle balance. Never add the two reports together.

[SwapDataBackup](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapDataBackup.mo#L209) and [DeletedSwapPool](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/DeletedSwapPool.mo#L269) expose their own actor balances and cycles available from the incoming call. The local readers have no separate actor or incoming cycle payment. The report therefore sets `incomingCycles` to `null`. It distinguishes the observed total `balance` from the pool's `liquid` cycles. This is partial coverage of J21 and J22.

## Operator workflow

1. Supply the trusted pool identity from [the refund client](../refunds/inventory.mjs), controller principal, verified Wasm SHA-256, network root key SHA-256, role, clock and age limits in integer milliseconds. Supply a [cycle policy](../operations/README.md) with the reserve and proposed workload. Limits evidence is mandatory. The fixture's numbers serve only the test.
2. Run one fresh read for the chosen role. Use a dedicated authenticated client scoped to the expected canister, controller, role and network. Keep the report private. Refresh after any change or on expiry. The result describes only the interval from `observedFrom` to `observedUntil`.
3. Check `state` before using any figures. An `unknown` reading withholds both amounts and role detail. Recheck the controller, pins, freshness, management and pool reachability. An unresponsive canister could be frozen or unreachable. Neither condition establishes a zero balance.
4. Check `detail.state` separately. A verified backup or complete book scan can coexist with a cycle shortfall. No result authorizes a transfer, fee change, recovery, deletion or top-up.

```js
import {getCycleInfo} from './capacity.mjs';

const common = {identity, operator, network, wasm, policy, clock, maxAgeMs};
const archive = await getCycleInfo({...common, role:'backup', maxBackupAgeMs},
  backupClient, {image, rootKey, vault, receipt});
const exits = await getCycleInfo({...common, role:'refunds'}, refundClient);
```

| State | Meaning at the later pool reading |
|---|---|
| `depleted` | Zero liquid cycles, even if the total includes locked cycles |
| `shortfall` | Positive liquid cycles below the chosen reserve |
| `met` | Liquid cycles meet the chosen reserve, with no assurance of future sufficiency |
| `unknown` | No valid current reading, with no fallback to previous values |

The reserve includes reported idle burn over the chosen days, the exit floor and a contingency per pending operation. `reserveGap` covers only this reserve. `ordinaryWork` separately shows the advisory for new work. A retired pool can meet the reserve while new work remains limited.

**Backup** accepts an optional independently retained [continuity receipt](../backup/README.md), image, network key and read-only vault. It verifies the complete sealed copy and compares its tip hash with the current certified tip at the same revision. A selected copy may be `current`, `expired`, `olderRevision` or `unavailable`. With no selection the state is `missing`, which says nothing about other copies. An earlier revision alone cannot prove ancestry. The reader neither lists archives nor checks retention policy. The report gives no assurance that a live Store can be restored.

**Refunds** requires the original pool to be retired. A complete [inventory](../refunds/inventory.mjs) at the same revision supplies counts of registered accounts, recorded operations and live positions. A failed or partial scan yields `unavailable`. No address, order, receipt or transfer detail leaves this view. Staging remains unobserved, and clearance stays disabled. Use the separate refund workflow for owner reconciliation.

## Adapter and safety boundary

The [installed scenario](scenario.mjs) shows the required interface. The trusted adapter exposes `principal`, `canisterId`, `network`, `role`, and three read methods.

- `query(method, ...args)` returns `{pool, at, value}` with the canonical target text, observation time and generated decoded query reply. The service uses only operator health, limits, terms, metadata and retirement inventory.
- `status()` reads management `canister_status` for that same target and returns `{pool, at, wasm, controllers, running, cycles, idleCyclesPerDay}`. Management uses update transport for this read. No pool update is issued.
- `rawTip()` returns generated Wire response bytes for the controller's certified tip query when verifying a selected backup.

Use authenticated, uncached reads and a trusted clock, preserve the original observation times, enforce transport deadlines and verify source attribution. The adapter and local process are privileged. The certified tip authenticates history. It cannot certify ordinary health queries or make a sequence of management and pool reads atomic. The service rejects reversed or stale readings, changes to the observed revision and budget inputs, inconsistent cycle movements and a changed authority. A slow inventory or archive verification can exceed the age limit. Use a fresh read without a selected copy to isolate an urgent pool observation.

## Reproduce locally

Review the [plan](proof/verification.toml), [TLA+ model](proof/Capacity.tla), [tests](capacity.test.mjs), [installed scenario](scenario.mjs), [ledger setup](../../test/rehearse.mjs), [installer](../../test/chunked.mjs), imported clients and lockfiles. Use CDK RSX 0.1.5, Java 21, TLA+ 1.7.4, Node 24, PocketIC 16.1.0 and the built [test ledger](../../peers/ledger/README.md). Install the locked dependencies of the parent test, backup and refund clients with lifecycle scripts disabled. Set `TLC_JAR`, `POCKET_IC_BIN` and an absolute `POOL_MANIFEST`. From this folder run

```sh
set -eu
mkdir -p target
run=$(mktemp -d "$PWD/target/check.XXXXXXXX")
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$run/design"
npm ci --ignore-scripts --no-audit --no-fund
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$run/checked"
cdk-rsx verify "$POOL_MANIFEST"
cdk-rsx test --artifact "$POOL_MANIFEST" --scenario scenario.mjs --output "$run/installed.json"
```

The [bounded checks](target/checked/report.json) explored 432 states, reached five witnesses and detected four faulty variants. Four unit tests include simulated depletion, locked balances, high limbs, stale samples, missing readings and role changes. The model abstracts the controller and evidence checks. Universal correspondence remains unresolved.

The [candidate9 PocketIC run](target/lifecycle9.json) exercised a real management read, authenticated controller queries, encrypted history verification, age and revision drift, invalid status, refusal of owner access, an ICRC deposit and retirement with one registered account. A deliberately large reserve demonstrated a shortfall without consuming the pool's cycles. Only fixture setup changes the pool or creates an encrypted archive, which is removed on exit. This run establishes neither production capacity nor live network readiness.
