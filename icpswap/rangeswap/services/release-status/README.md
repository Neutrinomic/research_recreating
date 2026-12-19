# Inspect a governed pool release

Use [inspectRelease](inspection.mjs) to check one provisioning job from the [registry](../registry/README.md) before deciding whether a manual review is necessary. A complete upload, an installed module and an activated market are separate observations. For example, the registry can still be waiting for confirmation after the expected code appears on the target. In that case the report says `installUncertain` and withholds the bytes. Do not retry an installation based on this report.

## What an operator sees

| Observation | Evidence and limits |
|---|---|
| Authority | Pinned registry and governance, exact registry controllers, batch admins and validators. A second permission-checked query distinguishes a hidden roster from a valid empty one. |
| Versions | Registry package version, registry and target IC versions, approved release version and exact job identifier. |
| Capacity | Management cycle balances and idle cycles burned per day for the registry and target. The original provisioning debit intent is separate. Incoming message cycles are unobserved. |
| Release | Approved SHA-256, byte length, ordered SHA-256 digests of up to eight 512 KiB parts and number of acknowledged uploads. Each digest is compared with the same local copy. |
| Target | Explicit target, exact registry and governance controller pair, module hash and installation version evidence. Creation before target assignment requires an explicit null target. |
| Market | Supply a creation ID to check a matching pool record and its activating, active, retiring or retired state. Without this ID, allocation remains unobserved. |

Only governance or a pinned registry controller can use the installer view. A named registry validator may inspect the evidence with the validator view. A registry batch admin alone may manage certain pool modes or order settings. This role grants neither view. The policy operator, batch roster and validator list confer no installation authority. Role membership in a report grants no new rights.

| Phase | Meaning | Installer copy on explicit request |
|---|---|---|
| `creationUncertain` | Awaiting the creation result | Withheld |
| `uploading` | Only a prefix is acknowledged | Withheld |
| `uploadUncertain` | Part submission has an unresolved result | Withheld |
| `uploaded` | All parts acknowledged and target still blank | Reviewed local image |
| `installUncertain` | The registry lacks a confirmed finish, even if a module hash is visible | Withheld |
| `installed` | Successful registry receipt and matching live target module and version | Matching local image |

The local copy is always detached from the input. It is omitted by default, non-enumerable when requested and always withheld from validators. The helper never loads or runs the image. An upload receipt cannot establish that remote chunks remain present. Management module hashes alone cannot establish that a market is active. The helper does not download the staging or active module.

## Use the local reader

```js
import {inspectRelease} from './inspection.mjs';

const pins = {network, registry, governance, controllers, registryWasm, poolWasm,
  target, jobId, release, creation, caller, role, clock, maxAgeMs};
const report = await inspectRelease(pins, adapter, reviewedPreparedWasm, {includeBytes:true});
```

Source pins independently from a trusted inventory. Use principal values, lowercase SHA-256 hex strings for both images and the network root key, positive BigInt IDs and release version, a clock returning integer milliseconds and a positive observation window. Use `installer` or `validator` for the role. The optional creation ID selects an existing allocation. The prepared image must be a reviewed Uint8Array. Verify its RSX build manifest before inspection.

The [fixture](scenario.mjs) shows the required privileged adapter. Bind its `network`, `canisterId`, `principal` and `role` to an authenticated session. Provide fresh, source-attributed observations with original timestamps and transport deadlines.

- `query(method,...args)` calls only generated registry queries and returns `{id, caller, at, value}`. The identifier is canonical registry text. The value is the generated decoded response.
- `status(id)` reads management status for that canonical identifier and returns `{id, at, controllers, running, wasm, cycles, idleCyclesPerDay, version}`. Use null for a blank module, BigInt for cycles and IC versions, and the actual management controller identity for each target. This read uses management update transport. The local adapter must independently authorize the observer to receive those results.

The registry's version and cycle readings bracket the management observation. A missing, changed, inconsistent, switched or stale observation yields `unknown` with no bytes or roster. Invalid operator configuration is rejected before use. Review reports privately and refresh before relying on them. Ordinary queries and management reads are separate observations. The adapter, local host and clock are trusted. A report cannot authorize a change, prove atomic state across canisters, establish workload capacity or attest to production safety.

## Upstream coverage

The [installer](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapPoolInstaller.mo#L58) and [validator](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapFactoryValidator.mo#L181) are roles in this registry. Their capacity readings refer to the same registry. Count it once.

| Upstream read | Local coverage |
|---|---|
| Both `getInitArgs` and `getCycleInfo` | Partial. Registry and governance pins, merged cycle balance and idle burn. No original constructor replay, installer position index or incoming call cycles. |
| Installer `getStatus`, `getVersion`, `getAdmins` | Partial. Registry module, controllers, versions and separate roster categories. No independent installer actor or installer-admin list. |
| Installer `getStagingWasm`, `getActiveWasm` | Partial. Checked local prepared bytes under the conditions above. No mutable staging service or remote byte retrieval. |

Changing installer admins, clearing chunks, batch controller and installer-admin changes and validating those proposals remain outside this reader. The test fixture uses privileged setup operations only inside disposable PocketIC.

## Evidence and reproduction

[Design checks](target/design/report.json) preceded implementation. The [full checks](target/checked/report.json) reached 240 bounded states and five witnesses, detected five faulty variants and passed four [unit tests](inspection.test.mjs). Universal implementation correspondence remains unresolved. The [installed run](target/release9.json) exercised all seven candidate9 uploads, a stopped target with an unresolved install, confirmed recovery, activation, authorized and revoked roles, reordered parts, altered bytes, wrong module and controllers, and stale readings. The test used the immutable main9 registry and a 3,220,187-byte candidate9 pool. Creation and part uncertainty were exercised only in local unit cases.

Two independent repeats used the same scenario and candidate9. The host transcripts include the pool directory, reviewed helper hashes, both image digests, test command and report hash. The local transcripts are unsigned.

| Registry | Installed report | Host transcript | Verification at repeat |
|---|---|---|---|
| guarded9-main | [Pass](target/guarded9-main.json) | [Full verification](target/guarded9-main-run.log) | Both manifests verified. Registry Wasm `37c2d3a57c664f5db6dd144c2b972f6c868a8ada105dee55fb2c22012d6d1c5e`. |
| main9 | [Pass](target/main9.json) | [Artifact preflight](target/main9-run.log) | Byte-identical to the original report. The registry README changed after the initial run, so [full source verification](target/main9.log) reported drift. The repeat checked the historical registry with same-image preflight and verified the pool manifest. |

Both runs used pool Wasm `b4104e864987658adf6e81c0fc3d064ceb98a5aad47c6dfc1b52448d0241dd9b`. Neither run establishes cross-release upgrade safety.

Review the [plan](proof/verification.toml), [model](proof/Inspection.tla), [scenario](scenario.mjs), [wallet](../registry/test/wallet.mjs), [pool loader](../registry/test/rehearse.mjs), [provision helper](../registry/test/provision.mjs), [chunk installer](../../test/chunked.mjs), generated clients and lockfiles. Use CDK RSX 0.1.5, Java 21, TLA+ 1.7.4, Node 24, PocketIC 16.1.0, installed locked registry and pool test dependencies with scripts disabled, and the built test ledger. Set `TLC_JAR` and `POCKET_IC_BIN` to the verified local tools. Run from this folder.

```sh
set -eu
mkdir -p target
run=$(mktemp -d "$PWD/target/check.XXXXXXXX")
export RANGESWAP_POOL_DIR=$(realpath ../../target/candidate9)
registry=$(realpath ../../target/registry/guarded9-main/build/registry.manifest.json)
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$run/design"
npm ci --ignore-scripts --no-audit --no-fund
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$run/checked"
cdk-rsx verify "$RANGESWAP_POOL_DIR/rangeswap.manifest.json"
cdk-rsx verify "$registry"
cdk-rsx test --artifact "$registry" --scenario scenario.mjs --output "$run/installed.json"
```
