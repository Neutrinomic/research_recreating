# Release images for the factory and installer

This separate RSX canister implements the staged and active Wasm part of [J21](../../../SPEC.md). It serves the actual reviewed bytes in pages. The [registry](../registry/README.md) still checks and installs the approved module. Activation here never deploys code or grants authority in the registry.

The [operator reader](read.mjs) verifies released bytes against an independently reviewed build. The [inspection client](../release-status/README.md) separately checks target identity, governance and the job after the registry receives those bytes. The local rehearsal joins both sides of the provisioning path without a live deployment.

## Before signing

Verify the expected service instance, its code, approver, role, registry, release version, session number, SHA-256 and exact length through independent review. Use the generated Wire client and a trusted caller binding. Public queries alone cannot establish approval or authentication. Never use a digest from an unverified response as the review pin.

A controller calls `configure` once with a registry, role 1 for the factory or role 2 for the installer, two uploaders and a separate approver. Use independent instances for the two roles. These four principals must be distinct, nonempty, and non-anonymous. Changes to the roster require a reviewed migration. Controller authority alone grants no upload or approval permission. Controllers can still replace the code, so secure control of the service is essential.

## Publish and inspect

1. Read `release_state`. The current session number is `high`, even after cleanup. When no upload is pending, the first uploader starts session `high + 1` with `upload_wasm_chunk(session, hash, size, index, part)`. Use zero-based indices, 512 KiB per part except the last, and at most 4 MiB total. Every part repeats the same size, session and full digest. After a lost reply check the uploader, session and received length before continuing. A conflicting session or offset is refused.
2. That uploader calls `combine_wasm_chunks(session)`. The canister requires the entire expected prefix, the Wasm header and an exact SHA-256 match. Incomplete and mismatched uploads cannot be read as sealed images. Code review must separately cover semantics, origin, controller policy, memory compatibility and install parameters.
3. Inspect the sealed bytes through `get_staging_wasm(session,index)`. The approver calls `activate_wasm(session,hash,registry,role,version)` for the next positive version. One local commit moves the image into permanent storage and ends the session. A later clear cannot remove a published release.
4. Use `get_active_wasm(version,index)` for the currently active version. A replaced version, a partial upload or a page beyond the declared length returns no page. The immutable earlier image remains available via `release_manifest(version)` and `get_release_wasm(version,index)`. Full reads by the operator helper check every length, the complete digest and a second observation of the selected manifest.
5. The registry approver can separately review the exact returned bytes and the ordered part hashes before registry admission. A pool only becomes available when the registry confirms the install and pin. The image version here is local to this service. Match it explicitly to the version authorized in the deployment plan.

```js
import {readImage, activateReviewed, clearReviewed} from './read.mjs';

// Each call is bound to the reviewed canister and the intended caller.
const pins = {registry, role, session, version, size, sha256};
const staged = await readImage(publicCall, {...pins, kind: 'staging'});
// After inspecting staged.bytes and approving the reviewed targets
const result = await activateReviewed(approverCall, pins);
if (result.state === 'recorded') {
  const active = await readImage(publicCall, {...pins, kind: 'active'});
  // active.bytes is detached. active.parts contains ordered SHA-256 hex strings.
}
```

## Clear or recover

Review the specific pending upload and its progress. The session owner or approver can call `clearReviewed(call, {...pins, received, sealed})` to invoke `clear_chunks` for exactly that observation. Changes to the session, byte count or seal state invalidate a stale clear. Both unsealed parts and a sealed staging image are eligible for cleanup. Cleanup releases the uploader lock. It cannot change the approved release list, the registry approval, a pending job or the target's management chunk store.

For an uncertain result, inspect `release_state`, `cleared` (the latest cleared session), and the immutable approval by version. A missed acknowledgment never triggers an automatic resend. Preserve external audit records when a session closes because the service retains only the latest clear marker. If the registry reports an uncertain install, identify the target and use its existing recovery process. Do not start a second installation.

| Code | Interpretation |
|---|---|
| 0 | Local operation recorded |
| 1 | Invalid header fields, bounds or identity configuration |
| 2 | Stale session, progress, version, target or role |
| 3 | Unconfigured service or wrong authority |
| 4 | Incomplete or unsealed upload |
| 5 | Module header or digest mismatch |
| 6 | All 16 release slots are occupied |
| 7 | Maintenance pause |

A seventeenth approval requires migration to an independently verified service with every earlier obligation preserved. Staged bytes are publicly readable only after seal. Approved code remains public indefinitely in this design. Do not stage private material.

## Local verification

Use the parent project's locked SDK 0.1.5, pinned toolchain, Node 24, PocketIC, Java, Python and TLC 1.7.4. Set `TLC_JAR` and `POCKET_IC_BIN` to the reviewed local binaries. The installed scenarios need the exact [fixture pins](proof/dependencies.sha256), including the parent build 10, guarded9-main registry and ledger outputs. Review the [plan](proof/verification.toml) and imported scripts before execution. Use the parent and registry test dependencies with lifecycle scripts disabled.

```sh
# Run in rangeswap/services/release-images
(cd ../.. && sha256sum -c services/release-images/proof/dependencies.sha256)
npm ci --offline --ignore-scripts --no-audit --no-fund --prefix test
mkdir -p target
run=$(mktemp -d "$PWD/target/repeat.XXXXXXXX")
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --offline --out-dir "$run/design"
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$run/full"
cdk-rsx verify "$run/full/build/releases.manifest.json"
python3 -I -B verify.py
```

The [model](proof/Images.tla) covers 81 states, nine witnesses and six deliberate faults. It abstracts the image digest, storage effects and authorization predicates. The [native tests](src/releases/tests.rs) and [reader tests](test/read.test.mjs) exercise stale observations, role and target checks, size bounds and immutable retention. The [factory trial](test/factory.mjs) populates 16 maximum-size inert images and reads every page back. The [installer trial](test/rehearse.mjs) stages the prepared 3,322,887-byte pool, supplies seven verified pages to the existing registry, clears a separate upload while that registry is working, then preserves an uncertain installation and a sealed image through same-build KEEP. Recovery confirms and activates that pool once.

The [offline checker](verify.py) verifies the archived local proof run and compares current application inputs with its pins. Results and limitations are in [EVIDENCE.md](EVIDENCE.md). A standard plan passing does not prove general correspondence, real-world performance, cross-subnet delivery, operator key management or live recovery.
