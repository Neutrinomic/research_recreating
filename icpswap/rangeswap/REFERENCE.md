# IC and ICRC reference checks

All **28 IC** and **4 ICRC** example configurations from CDK RSX 0.1.5 passed. TLC checked 194 invariant entries and one temporal property. Across the 32 independent searches it visited 44,232 distinct states, counting each search separately. Each search ended with an empty queue. The loaded-module lists cover all 25 IC and both ICRC library modules in the two exported directories.

These searches check the SDK's finite examples under their own assumptions. They establish no end-to-end guarantee for RangeSwap, its AMM arithmetic, installed Wasm or a deployed ledger. See the [app verification plan](proof/verification.toml) for the application claims. Additional witness and mutation runs belong to their respective suites.

## How to use the results

- For funding and refunds, inspect `LedgerDesk` for allowance changes, `Checkout` for ambiguous transfers and `PairedOrders` for matching receipts to distinct orders. `HistoryReader` covers the separate ICRC-3 archive and history assumptions.
- For recorded work, `Market` exercises Rechain replay, Takt remote tasks and Reactor frames. Its transport acknowledgement alone cannot establish that a payment happened.
- For recovery, `RecoveryDesk` checks `EventuallyClassified` under weak fairness of timeout and strong fairness of fencing and successful callbacks. A real ledger must provide final evidence for any corresponding release decision.
- For upgrades, read `SnapshotDesk` and `UpgradeDesk` together. Restoring local state cannot roll back an external ledger. Reconcile outstanding receipts before resuming dispatch.

## Reproduce

Use the CLI from the same release, Python 3.11 or later, Java 21 and the [pinned TLA+ tools 1.7.4 JAR](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4). Set `TLC_JAR` to the JAR's absolute path. From the project root run the [reference runner](tools/check_reference.py).

```sh
python3 -B tools/check_reference.py
```

The runner checks the JAR digest and CLI version. It exports a fresh kit with `--target ic --standard icrc`, then runs each original configuration with those flags. The run directory under `target/reference-*` contains `inventory.json` plus each example's `summary.json` and `Safety.log`. The table lists loaded dependencies, omitting the example itself and TLA+ standard modules. Each example name identifies its matching `.cfg` and `.tla` in the indicated directory relative to `kit/verification/`.

## `targets/ic/examples/`

| Example | Distinct states | Loaded SDK dependencies |
|---|---:|---|
| ApiDesk | 2,433 | ICSystemAPI |
| BuilderDesk | 190 | ICCallBuilder, ICContext, ICCycles, ICRules, ICSystemAPI |
| CertifiedDesk | 374 | ICCertification |
| ChunkDesk | 120 | ICChunks, ICInstall, ICManagement |
| ClockDesk | 1,072 | ICClock |
| ContextDesk | 372 | ICContext, ICCycles, ICRules |
| CycleCall | 17,602 | ICCycles, ICRules |
| DrawDesk | 490 | ICManagement, ICRandom, ICRules |
| EnvelopeDesk | 94 | ICEnvelope, ICIngress |
| FleetDesk | 79 | ICManagement, ICObservations |
| FlexibleDesk | 126 | ICFlexibleHttp, ICHttpOutcall |
| GatewayDesk | 1,127 | ICHttpGateway |
| ImageDesk | 46 | ICChunks, ICImageTransfer, ICInstall, ICManagement, ICRules, ICSnapshot, ICStable, ICSystemTasks |
| IngressDesk | 8,882 | ICCertification, ICIngress |
| KeyDesk | 258 | ICChainKey |
| ManagementDesk | 1,364 | ICManagement |
| Market | 766 | AsyncDelivery, ICCall, MarketReducers, ReactorFrame, Rechain, TaktRemote |
| OutcallDesk | 1,422 | ICHttpOutcall, ICRules |
| ProvisionDesk | 236 | ICInstall, ICManagement, ICProvision, ICRules |
| QueryDesk | 42 | ICCycles, ICQuery, ICRules |
| RecoveryDesk | 2,895 | ICRules, Recovery |
| ResourceDesk | 486 | ICManagement, ICResources, ICSystemAPI |
| SnapshotDesk | 22 | ICManagement, ICSnapshot |
| StableDesk | 180 | ICRules, ICStable |
| StopDuringHttp | 20 | ICHttpOutcall, ICManagement, ICRules |
| UpgradeDesk | 152 | ICInstall, ICManagement |
| VisibilityDesk | 202 | ICManagement, ICVisibility |
| WakeDesk | 344 | ICRules, ICSystemTasks |

## `standards/icrc/examples/`

| Example | Distinct states | Loaded SDK dependencies |
|---|---:|---|
| Checkout | 1,143 | ICRCLedger, ICRules |
| HistoryReader | 744 | ICRCHistory |
| LedgerDesk | 264 | ICRCLedger |
| PairedOrders | 685 | ICRCLedger, Recovery |
