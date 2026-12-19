# Emergency pause for a registered pool

[The client](pause.mjs) lets the enrolled governance controller request business mode 2 on one activated candidate9 pool. It uses the pool's existing controller-guarded `set_mode(2)`. Trades can advance the canister version while a person reviews the request. The normal registry batch checks an exact version and can become stale under this load. This procedure leaves that check and all canister code intact.

**A successful observation is temporary.** The registry is an authorized pool controller. On [the updated registry](../../../target/registry/guarded9-main/report.json), only governance or a current registry controller can execute a mode change. Delegated registry administrators can preview ordinary transitions. The earlier registry allowed a delegate to select open or exit mode during a pause. Verify the installed registry version, coordinate with other controllers and continue checking the mode.

## Runbook

1. Confirm the incident, halt competing administrative work where possible, and load an independently approved enrollment and both verified generated Wire clients. Record the approved pool principal, registry principal and governance controller as canonical text, the registry creation ID as a positive BigInt and the pool module SHA-256 as lowercase hex. The only supported pool digest is `b4104e864987658adf6e81c0fc3d064ceb98a5aad47c6dfc1b52448d0241dd9b`. Never derive the expected enrollment from the incident endpoint.
2. Use one authenticated transport bound to that controller and the intended network. Call `prepare()` once. Show the frozen proposal to the operator, including the identities, creation, hash, current mode, revision, epoch, pending operations, mode-change count and remaining ability to restore. The pool reserves its last changes for pausing and withdrawals. Near that limit, full reopening may become unavailable even though mode 2 is permitted.
3. Pass the same proposal object to `execute` with a callback that presents it and returns the boolean `true` only after explicit approval. The default 30-second monotonic window starts before the first read. A refusal, expiry or failed preflight consumes the attempt. Check any failure independently before initiating a new review.
4. Save both the reply classification and the fresh observation. Use `inspect()` to recheck the same pool without sending another pause. Escalate an unconfirmed outcome or later authority change. Never automate a retry or reopening. Preserve any ingress receipt and independently review policy history and pending settlements before any later recovery.

```js
import {emergencyPause} from './pause.mjs';

const session = emergencyPause({enrollment, poolWire, registryWire, io});
const proposal = await session.prepare();
const result = await session.execute(proposal, async details => {
  return await operatorReview.requireExplicitApproval(details);
});
await incidentLog.record({proposal, result});
```

The example shows the host's integration points. There is no live signer, key storage, network selection, automatic confirmation or scheduling in this package. The host supplies `io.identity()` returning the authenticated Principal and `io.query(request)` and `io.update(request)` returning raw response bytes. Requests carry `canisterId`, `method` and `arg`. The management update `canister_status` also carries the pool's `effectiveCanisterId` for routing. Bind the signer throughout the session, authenticate and freshness-check responses, bound transport waits, and disable automatic resubmission. Use trusted approval UI, a monotonic clock and an incident log capable of retaining BigInt values. See the [local adapter](scenario.mjs) for an example.

## What the evidence means

- Before review, after approval and after the write attempt, the client checks registry governance and revision, the active creation and original pool digest, activation terms, controller-only limits and health, and management status with exactly the governance and registry controllers. It scans the supported registry's 16 sequential batch slots through the first unused slot. A waiting or unresolved step for this creation blocks the attempt. It refuses incompatible modes, retired registrations, dispatch pauses, exhausted pause capacity, policy changes and version rollback. It permits ordinary version advances.
- One session sends at most one business update. Once sent, the host receives `reply` of `accepted`, `refused` or `unknown`, independently of the state observation. A missing, malformed or lost reply triggers fresh checks. `paused-observed` requires mode 2, a later version, one increment each of epoch and mode count, unchanged registry revision and a matching registration, authority and digest. An unsuccessful read or incompatible state yields `unconfirmed`, even after a positive reply. A matching state cannot identify who caused it.
- Pool mode 2 blocks new ordinary trading and holds unsent payments. It keeps reads and receipt reconciliation available. A transfer already in flight can settle. A verified incoming payment that requires a refund remains reserved until policy permits delivery. The client never invokes a transfer, changes dispatch, upgrades code or reopens the pool.
- The reads span multiple messages. Another controller, upgrade, retirement, policy decision or registry batch can intervene between any observation and execution. There is no atomic compare-and-set on the existing endpoint. The canister enforces controller authority when it executes the call. A review timer cannot recall submitted ingress. Session consumption is local to one process and provides no cross-session exclusion.
- The registry identity, code and batch layout, host, trusted clients, query provenance, enrollment and signer are assumptions. Membership in the controller pair does not grant management access to the registry itself. This client checks the installed **pool** hash directly. It does not prove registry code integrity, complete upgrade provenance or simultaneous truth of all responses. Treat untrusted or stale reads as unavailable.

## Local verification

From this directory use Node 24, RSX CLI 0.1.5, the reviewed locked dependencies of this package, the pool test package and registry test package, and the project's local PocketIC and TLC setup. The commands below are for the historical source tree. Use the [current test](#registry-permission-change) with the updated registry. Both installed scenarios require the local ledger peer and the immutable pool and registry releases. Use new output paths for subsequent runs.

```sh
npm ci --offline --ignore-scripts --no-audit --no-fund
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir target/recheck
cdk-rsx verify ../../../target/candidate9/rangeswap.manifest.json
cdk-rsx verify ../../../target/registry/main9/build/registry.manifest.json
cdk-rsx test --artifact ../../../target/candidate9/rangeswap.manifest.json \
  --scenario scenario.mjs --pocket-ic "$POCKET_IC_BIN" --output target/repeated-install.json
```

The [bounded model](proof/EmergencyPause.tla) ran before client implementation. The [RSX report](target/checked/report.json) records 127 distinct states, seven witnesses, four detected control faults and the [54 client tests](pause.test.mjs). Faults omit approval, bypass target freshness, repeat after an unknown reply or accept an unverified observation. The model covers one initially open activation, a possible change before sending, optional trading, one delivery and one observation. It establishes no general implementation correspondence or liveness guarantee.

The historical [fresh-install result](target/installed3.json) covers the original pool, a registry with SHA-256 `367b1b6557ff2bcec5f625540317693f1bb1559b5412d6b298781f7810d410bc` and two local ICRC peers. The scenario rejects a direct call from a delegated administrator, invalidates a registry version with a trade, trades again during preflight, drops a committed pause reply, verifies the pause and reads, reconciles one paid output, observes a reserved refund and demonstrates a separate delegated transition to mode 1. This is local evidence only. No live network operation was performed.
## Registry permission change

The [subsequent run](../../../target/final9-emergency.json) uses registry `37c2d3a5` with the same generated Wire clients. Delegated attempts to establish a pause, reopen or enable exits were all refused. They left no batch receipt, the pause stayed effective and only governance selected exit mode. See the [retained history and revocation tests](../../../NEON-REVIEW.md#governed-market-rehearsal).

To repeat the current check, run the following from the RangeSwap application directory. Historical tests require the original source tree and project paths.

```sh
python3 -I -B tools/guarded_journeys.py
cdk-rsx verify target/registry/guarded9-main/build/registry.manifest.json
cdk-rsx test --artifact target/candidate9/rangeswap.manifest.json \
  --scenario services/operations/emergency/target/guarded.mjs --output target/repeated-pause.json
```
