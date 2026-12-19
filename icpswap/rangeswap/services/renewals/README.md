# Owner wallet for withdrawal renewals

This headless Node wallet covers the build 12 withdrawal renewal methods on an original RangeSwap pool. A renewal withdraws the selected asset in full to the caller's default account. Signing never authorizes a different ledger, a partial withdrawal, a recipient chosen by an operator or a retry in the background.

## Before signing

Start with the original pool receipt. Preserve its network, pool, registry, creation number, ordered ledgers and signing principal even if the registry now returns another pool for the same pair. Use one private SQLite journal per such identity. On reconnect open the same path with `create: false`. Use `create: true` only for first setup. A missing, nonprivate or mismatched journal stops the wallet.

1. Call `preflight(ledger)` for the asset to withdraw. The owner must have no ordinary protected attempts left on that asset. The pool must confirm the last withdrawal released exactly the available balance, no selected-asset reservation remains, no funding is pending and no positions remain. An outstanding payout on the other asset stays independent. Only the selected ledger needs to answer a live fee read.
2. Show the returned guidance. `not_exhausted` directs the owner to the ordinary withdrawal flow. `below_fee` leaves dust available. `pending_obligation`, `policy_denied`, `invalid_owner` and `capacity_exhausted` stop the flow. `inspect` directs the owner to the outstanding ID. For either cooldown, wait until the specified nanosecond timestamp and read again.
3. For `refresh_fee`, call `review(ledger)`. The proposed action is only `request_asset_fee_refresh(asset)`. Show both cached fees and the live selected fee. Ask for explicit approval. Independently query fresh terms afterwards, including after a timeout. This action never submits a withdrawal.
4. For `ready`, call `review(ledger, expiresNs)`. Show the entire frozen proposal, including caller, original creation, network, pool, ledger, default destination, asset, renewal ID, ordinary high, gross, both fees, net, epoch, allowance, expiry and exact method and argument bytes. The canister's `consent(plan)` text supplements those fields for renew, verify, reconcile and resume. It is not available here for fee refresh. Treat the message as untrusted display text.
5. Call `sign(plan, approve)` once. The approval callback receives an independent copy. Require the owner's deliberate confirmation of that exact copy and return literal `true` only on approval. The wallet rejects edits, copied or superseded plans, stale observations and signer changes. It rereads terms after confirmation, checks expiry and commits the exact intent before handing bytes to the signer. Call `invalidate()` on navigation or identity change.

Renewal 1 is immediately eligible after a definitive final ordinary refusal, subject to all other guards. Each asset has its own ID sequence and eight protected renewals. Further attempts draw on a pool-wide allowance of up to 65,536 shared entries. Availability can change before admission. Fresh renewals of the same asset are at least 900 seconds apart. Each needs new consent expiring within 300 seconds. A refusal including BadFee releases credit immediately. Release never bypasses the cooldown. The ordinary high-water mark can already be the maximum unsigned 64-bit integer.

## Adapter contract

Import `renewalWallet` from `./client.mjs`. Supply unsigned 64-bit amounts, IDs, blocks, creation numbers and nanosecond times as JavaScript BigInts. Principals can be principal objects, canonical text or generated Wire bytes. The ledger selector is an actual ledger principal.

```js
import {renewalWallet} from './client.mjs'

const wallet = renewalWallet({
  identity: {network, pool, registry, creation, ledgers: [ledger0, ledger1]},
  owner, actor, ledger, now, path, create: firstSetup
})

try {
  const view = await wallet.preflight(ledger0)
  if (view.reason === 'ready') {
    const plan = await wallet.review(ledger0, await now() + 180_000_000_000n)
    const display = await wallet.consent(plan)
    const result = await wallet.sign(plan, shown => confirmExact(shown, display))
    if (result?.next === 'inspect') await showReceipt(await wallet.inspect(ledger0))
  } else {
    await showGuidance(view)
  }
} finally {
  wallet.close()
}
```

The host supplies the adapter, trusted clock, UI and signer. `network` identifies the trusted network key by lowercase SHA-256 hex. Pin it independently. The local fixture hashes the PocketIC subnet public key. `actor` exposes the current `principal`, `canisterId`, `network` and generated `wire` object. Implement these methods on that same authenticated connection.

| Method | Contract |
|---|---|
| `actor.query(method, ...args)` | Call the original canister as owner and return the decoded Wire query result. |
| `actor.sign(method, bytes)` | Recheck the signing session and canister, submit the exact Wire update bytes once and return the raw response bytes. |
| `actor.icrc21(bytes)` | Send the Candid envelope to `icrc21_canister_call_consent_message` on that pool as owner. Return raw Candid bytes. |
| `ledger(principal).icrc1_fee()` | Resolve this exact ledger on the same trusted network and return its fee in atoms. |
| `now()` | Return trusted current time in nanoseconds. |

The signer owns private keys and transport security. A forged adapter, uncertified responses or a compromised clock defeat those trust assumptions. This library compares the identities and returned terms and performs no network discovery. The local test adapter in `interop.mjs` uses PocketIC sender impersonation. It is unsuitable for a live wallet.

## Recovery

An admission confirms that the request exists. Inspect the original asset and renewal ID for the actual result. A definitive admission decline permits a new review. A conflict, malformed reply, missing status, lost response, local crash or a timeout leaves the signed intent unresolved. Never assume a rejected network call means that the pool refused. A timed-out call may complete later. The default call timeout is 30 seconds, configurable up to 300 seconds. The approval callback has a 300-second timeout.

Use `inspect(ledger, id)` for any existing row, or omit the ID for the latest local intent. It checks the caller-bound pool and asset, route 7, output leg 1, default destination and settlement shape. The latest local intent also binds gross, fee and expiry. A prior release or payment stays final. `history()` returns the local event sequence and latest intent per asset. Inspecting an external row does not adopt it or authorize a transfer.

| Observed state | Owner action |
|---|---|
| `reserved` | Only if unassigned, review `reviewRecovery(ledger, id, 'resume')` to dispatch the existing reservation. |
| `sent` | Wait for the worker and inspect again. |
| `unknown` | Supply an exact ledger block hint to `reviewRecovery(ledger, id, 'verify', block)`. Verification alone leaves the status unchanged. Separately approve `'reconcile'` for that same block and inspect again. |
| `missing`, `disputed` or conflicting evidence | Preserve the journal and obtain authoritative original-pool evidence. No automatic resend or administrative release is offered. |
| `released` | Wait for the cooldown and obtain a fresh review with the new ID. |
| `paid` | Display the settled net and ledger block. Optional verification can recheck that block. |

Recovery plans use the same `consent` and `sign` flow. A false verification or reconciliation reply supplies no proof of payment. Treat an absent receipt after a lost ingress reply as unresolved even after expiry. This conservative rule can block further action indefinitely when no definite result becomes available.

The journal uses exclusive creation, mode 0600, SQLite FULL synchronous commits, append-only triggers and a transaction checking the observed sequence. Store it inside a private directory on reliable local storage and back it up consistently. Multiple open instances must share the same journal. A concurrent change can require inspection even if the canister accepted the request. The file contains cleartext financial history and exact unsigned request bytes. A privileged local attacker can replace, roll back or tamper with files. This is neither a key vault nor a replicated audit log.

## Local verification

Use Node 24, the project CLI 0.1.5, the reviewed PocketIC binary, TLC 1.7.4 and the pinned offline dependency cache. Run in this directory after checking the scripts. The sibling test and upgrade helpers need their own pinned dependencies installed with lifecycle scripts disabled. The original build artifacts, source snapshots and ledger Wasm must still be present for the full check.

```sh
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
export CARGO_TARGET_DIR="$PWD/target"
npm ci --offline --ignore-scripts --no-audit --no-fund
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir target/plan-rerun
node --test client.test.mjs
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir target/proof-rerun
base=../../target/candidate11/rangeswap.manifest.json
next=../../target/upgrade1112/rangeswap.manifest.json
cdk-rsx verify "$base"
cdk-rsx upgrade preflight --baseline "$base" --candidate "$next"
RANGESWAP_CONTINUED_ROWS=32767 cdk-rsx upgrade rehearse \
  --baseline "$base" --candidate "$next" --scenario scenario.mjs \
  --output target/keep-rerun.json
```

The successor was built in the predecessor's recorded compiler root. After restoration, direct standalone verification of the successor at that original source path sees the predecessor. `snapshot.mjs` checks the recorded inputs against the preserved successor tree with only this prefix remapped. The proof plan also checks pinned dependency hashes and native tests. KEEP is a separate installed check. The bounded TLA+ model covers one owner, one asset and at most two attempts. The checks do not prove trace refinement, eventual delivery, live capacity or production readiness.
