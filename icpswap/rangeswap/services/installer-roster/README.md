# Review and replace installer uploaders

[Design and assumptions](DESIGN.md) · [Client](batch.mjs) · [Native tests](batch.test.mjs) · [PocketIC scenario](scenario.mjs)

This Node.js 24 client changes the two uploader identities on 1–16 reviewed installer services. It checks all targets first, then works in the order you confirmed. Each service commits its own change. A later refusal leaves earlier changes in place.

Only a controller of the named installer may read its roster, inspect its rotation history or replace the uploader pair. The release approver still controls publication. Replacing uploaders grants no authority to deploy a release, manage a pool, alter canister controllers or change the registry. The client never invokes management methods.

## Before signing

Supply a trusted local host, the expected deployment metadata and matching generated Wire methods. Each entry in `targets` must pin a distinct `service`, its `wasm` hash, the installer `role` 2, its `approver` and an authenticated `actor`. Use the same signer and registry across the batch. Keep the signer, registry, installer identities and approvers independent of all old and new uploader identities. Different installers can share an approver. Principal inputs accept canonical text, generated Principal objects or principal bytes.

The actor exposes `network`, `wasm`, `role`, `registry`, `approver`, `principal`, `canisterId`, `wire` and `update(method, bytes)`. The host must authenticate all these bindings, use its trusted signer and verify replicated replies. Both hashes are lower-case, 64-digit hex. Local tests use the subnet public key digest as the network pin. Comparing labels alone cannot attest an endpoint, code or signer. Require independent review of the controller role and installed image. This client depends on honest hosts, service-side revalidation and retained history without rollback.

```js
import {installerBatch} from './batch.mjs';

const batch = installerBatch({network, signer, registry, targets});
const plan = await batch.review([
  {service: targets[0].service, uploaders: [alice, bob]},
  {service: targets[1].service, uploaders: [carol, bob]},
], expiresAt);
const text = batch.describe(plan.snapshot);
// Present the complete text and digest to the operator before any confirmation.
```

The example assumes two targets. Always name each service in the same order as the pins. Choose `expiresAt` in Unix milliseconds. The optional trusted `clock` defaults to `Date.now`. Review checks the complete existing roster, version and stage. Reordering the same two identities is refused.

Preserve the exact snapshot and the confirmation separately in trusted durable storage before authorizing a write. Use private storage for identities and pending image metadata. Bind operator confirmation to the full ordered plan and digest. A checksum stored beside a file is insufficient proof of operator intent.

```js
// Load the previously saved snapshot and the independently approved SHA-256.
const review = await batch.inspect(savedSnapshot, approvedDigest);
if (review.outcome === 'ready') {
  const result = await batch.apply(savedSnapshot, approvedDigest);
  // Preserve every result row and show the next action.
}
```

The client checks the deadline immediately before handing each replacement to the actor. If signing or submission queues at the host, enforce the same deadline there. Authenticated read operations remain available. The server may finish an earlier request later. The host must enforce a trusted clock, protect unexpired confirmations, and avoid sending the same plan from multiple operators. Configure a call timeout of 1–300,000 ms with `timeoutMs`. The default is 30 seconds. A timeout does not cancel an in-flight call.

## Interrupted work

Reopen the same target bindings and inspect the saved snapshot. Read-only inspection uses authenticated replicated updates and works after expiry. Each receipt must match the service, signer, revision and complete Wire-encoded change. The latest roster alone cannot establish who authorized a change.

| Row | Operator action |
|---|---|
| `confirmed` | Preserve the receipt. No new write will be sent for this revision. |
| `ready` | Prior terms match. Resume the same authorized plan if the batch is ready. |
| `unchecked`, `unavailable`, `unconfirmed` | Stop. Check access, image, transport and exact receipts. A previous send might still commit. Inspect again before resuming. |
| `expired` | Recover prior receipts. Create and confirm a fresh plan for any remaining targets. |
| `paused` | Even a matching receipt on a paused service stops the batch. Wait for the service owner to resume, then recheck the full plan. |
| `stale`, `conflict`, `superseded` | Review the latest roster and stage. A different signer may have acted. A superseded receipt is valid historical evidence. Require new consent for further changes. |
| `invalid`, `policy`, `full` | Inspect policy and limits. At 65,536 accepted revisions a reviewed migration is needed. |

A batch returns `complete` only with a matching receipt per service. The status is a sequence of observations. It cannot guarantee that no subsequent revision was committed while other targets were being inspected. A stopped batch may contain ready rows. Review every row. Do not isolate a ready row and apply it under the old batch digest.

If an outgoing uploader owns staging, the session freezes. Only the independent approver can clear the exact abandoned session. That uploader cannot be restored while those bytes remain. An unaffected staging owner keeps their work. Approved releases and original rotation receipts remain readable after later changes.

## Local verification

Read [the check plan](proof/verification.toml) and the scripts first. Use the project's pinned RSX CLI 0.1.5, Node.js 24, cached dependencies, Python, Java, `TLC_JAR`, `POCKET_IC_BIN` and the local artifact in the dependency list.

```sh
set -eu
npm ci --offline --ignore-scripts --no-audit --no-fund
mkdir -p target
run=$(mktemp -d "$PWD/target/repeat.XXXXXXXX")
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --offline --out-dir "$run/design"
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$run/full"
```

The model uses `ICRules!Commit` with the IC target. No ledger operations are modeled or called. Native tests exercise the client with simulated peers. The installed custom check exercises generated Wire codecs and real service reducers on disposable local PocketIC instances. This is bounded evidence. Universal correspondence, controller key security, recovery after rollback, live infrastructure and throughput remain unverified.

## Recheck saved results

Review [verify.py](verify.py). From this directory in Bash, compare the pinned runs and sources to [evidence.json](evidence.json).

```sh
set -euo pipefail
python3 -I -B verify.py | cmp - evidence.json
```

The check requires the retained [proof directory](target/checked/report.json), [PocketIC report](target/checked/installed.json) and [release image files](proof/dependencies.sha256). It does not execute the archived program.

The model first passed 1,213 states without a delayed original request. Adding a delayed delivery after retry expanded the check to 3,219 states, 11 reachable witnesses and 11 detected controls. The late-delivery control exhibits an original send, an interruption, a retry, a committed update and a late delivery. A reducer that accepted the stale update twice would violate the at-most-one change rule. The installed test verifies replay code 8 and the absence of a second receipt.

Review also identified an expiry check before the last actor validation pass. The final client checks expiry at the actual handoff. The final native suite includes this boundary case.

The final run passed all 16 native tests. Its local installation exercised 16 installer-role services and one factory. The 16-service review and commit took 96 replicated updates across those installers and measured 738,819,928 total cycles from their balances. The plan was 9,913 bytes. The largest observed client request was 263 bytes and the largest reply was 295 bytes. These are local samples. Signer overhead, a separate inspection pass and future recovery calls are outside the 96-update measurement.
