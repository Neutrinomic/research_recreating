# Review factory and installer proposals

Use this [J21](../../../SPEC.md#9-operate-the-service) reader to check a proposal **without executing it**. Each result contains `executable: false`. There is no signing or update method. The [PocketIC scenario](scenario.mjs) uses a separate fixture writer to populate a local registry and verify its observable state before and after each group of reviews.

## What changes for an operator

The [upstream pool validator](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapFactoryValidator.mo#L85) accepts adding a new non-anonymous controller to a known pool. On RangeSwap a third controller would prevent the [management observer](../registry/src/management.rs) from recognizing the pool. The reader shows the affected targets, blocks the proposal and points to narrower pool permissions. An existing pool and its pending transfers keep their original controllers.

RangeSwap provisions idle pools directly. The [upstream installer list](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapFactory.mo#L974) has a different meaning. Upstream enrollment replaces the whole list and sorts by weight. Here, enrollment and removal assess individual [pool candidates](../registry/src/installer.rs). There are no external installer roles or subnet-routing promises. A weight is an unsigned 32-bit value. An enrollment shows the proposed weight. `queue_pool` would start at zero and a separate authorized operation would be required to set another weight. Neither happens in the reader.

| Upstream proposal name | Evidence required here | Possible completed finding |
|---|---|---|
| `batchAddPoolControllersValidate` | Active or retired creations, original membership and exact controller set | Already satisfied or would add an extra controller |
| `batchRemovePoolControllersValidate` | Active creations only | Already absent or would remove the registry or governance |
| `batchAddInstallerControllersValidate` | All idle candidates in the approved queue | Separate installer controllers unavailable |
| `batchSetInstallerAdminsValidate` | All idle candidates, distinct proposed admins outside privileged identities | Separate installer admins unavailable |
| `addPoolInstallersValidate` | Approved, empty pools bound to this registry and absent from the creation and idle lists | Candidate observations only |
| `removePoolInstallerValidate` | Exactly one currently queued idle pool with matching weight and version | Candidate observations only |

Only governance may review the four batch requests. The two queue reviews also allow pinned registry controllers, matching the [factory permission check](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapFactory.mo#L1142). Explicit limits are 1–8 distinct targets and 1–8 distinct principals per request. A fleet-wide review refuses a partial list, even when it cannot fit in eight entries. Split batches cannot substitute for a complete fleet review.

## How to read an outcome

- `already-satisfied` means every requested membership or absence was observed. No operation is needed.
- `blocked` includes the evidence and a reason. Check the returned `hint`. A successful candidate assessment is still insufficient to change the queue.
- `denied` means the request was refused or the evidence was incomplete. A zero-based `atIndex` may identify one failed target. No earlier rows are returned as successful. Refresh the whole request after fixing the reported problem.

## Host contract

Use [review.mts](review.mts) with a trusted host and generated readers. Keep deployment pins and authentication separate from proposal data. Use canonical principal text, the network root key SHA-256, native BigInts for IC versions and creation numbers, and integer milliseconds for clocks. Bind the caller independently from the proposal and use its authenticated identity for registry queries. Obtain target status from a separate authorized observer when necessary. The two query vocabularies are type-checked against the exact generated Wire clients. Every reply must include its network, source and fresh observation time. Collect fresh evidence in response to each read.

```ts
import {review, type Readers} from './review.mts';

async function checkMembership(readers: Readers, market: {
  id: string, version: bigint, creation: bigint, phase: 3 | 5
}) {
  const {registry, network, governance} = readers.anchor;
  const issuedMs = await readers.clock();
  const info = await readers.registry(registry, 'service_info');
  const config = await readers.registry(registry, 'metadata');
  return review({
    method: 'batchAddPoolControllersValidate', registry, network,
    registryVersion: info.value.ic_version, revision: config.value.changes,
    issuedMs, expiresMs: issuedMs + 30_000,
    targets: [market], controllers: [governance]
  }, readers);
}
```

The observation window is at most 30 seconds. Registry status, membership, target status, version, Wasm, controllers, activation terms, queue and caller are checked again. A stale version, mismatched source, missing evidence or changed earlier weight invalidates the batch. The operator must refresh any proposal that crosses its deadline. The observations are sequential. A change after the last observation of an individual canister may be invisible. Queries and management status are supplied by the host. This code does not authenticate a browser session, independently certify responses, or establish a production authorization boundary.

The queue projection covers visible candidates and up to 32 entries in each of phases 2–5. It checks active token registration. Disabled token records, in-flight provisioning jobs, unexposed capacity reservations and intervening updates can still prevent enrollment. A candidate may have been used between reads. Idle candidates with an older release hash require a separate investigation. No report can be sent to the registry to bypass its admission checks.

## Repeat the local evidence

Use Node 24, the project CLI 0.1.5, Java 21, the pinned TLC JAR and local PocketIC. Set `TLC_JAR`, `POCKET_IC_BIN` and the local library path as in the main project. Review the [plan](proof/verification.toml), [scenario](scenario.mjs), [test cases](review.test.mjs), [model](proof/GovernanceReview.tla) and [input hashes](proof/dependencies.sha256). The registry and shared test directories need their locked Node dependencies. Use fresh output directories. Run from this directory.

```sh
set -eu
mkdir -p target
out=$(mktemp -d "$PWD/target/run.XXXXXXXX")
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --offline --out-dir "$out/design"
npm ci --ignore-scripts --offline --no-audit --no-fund
sha256sum --check proof/dependencies.sha256
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$out/checked"
```

The [registry verification](target/registry.json) and [pool verification](target/pool.json) used the original sources for guarded9-main and candidate10, respectively. Frozen output hashes allow later evidence review even when the working tree has changed. Always inspect the original source archive and proof before relying on an old build.

The [design check](target/design2/report.json) covered 768 distinct states, 12 witnesses and ten expected violations. A first model run needed explicit initial Boolean assignments. An initial fixture also demonstrated that parallel management status reads can conflict when two callers drive the same PocketIC round. The scenario now observes peers in order. The [full run](target/checked/report.json) uses the same bounded model, strict TypeScript, 21 dependency pins, eight unit tests and a [fresh installed test](target/checked/installed.json). The [installed log](target/checked/installed.log) records all six reviews, including an independently initiated weight change and a successful reread with fresh pins. This is finite local evidence. Universal correspondence between the checker and implementation remains unresolved.
