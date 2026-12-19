# Recovering a renewal that may never have reached the pool

Use this optional Node adapter only with the original renewal wallet and its existing private journal. It does not change the canister or the frozen client. The recovery key includes the network, original pool, registry creation, signing owner, asset and renewal ID. It never uses the ordinary request number for a renewal.

## Owner journey

1. Show **Check original withdrawal**. Open `sameNumber(options, ledger)` with the original wallet options, its existing absolute journal path and the ledger principal or canonical text. Call `inspect()`. A missing row does not establish a refusal. If a matching row exists, continue that payment. The owner can inspect its signed version in `winner`.
2. If the journal still has an unresolved submission and the pool reports no row, show all signed versions from `history().versions`. Wait until the latest signed expiry. No local timeout clears a version. If the pool reports a different next number, stop and locate the original receipt.
3. Offer **Review withdrawal again using the same number**. Call `review(newExpiryNs)` for a new expiry within 300 seconds. A live fee change can produce only a separate fee refresh. After confirming that action read the fees again and request a new review. Calls fail closed if the owner, original creation, eligibility, number or terms have changed.
4. Display `warning`, all prior versions and the complete `proposed` action. Highlight the original pool, renewal ID, default destination, asset, gross, current fees, net, remaining capacity, epoch, expiry and exact method bytes. For a renewal or receipt action display `consent(plan)` as additional ICRC-21 text. Ask for explicit fresh confirmation. An earlier approval never authorizes a second submission automatically.
5. Call `sign(plan, approve)` once. The approval callback must explicitly return literal true without editing its copy. After every outcome call `inspect()` again. A refusal of the latest version leaves older uncertainties open. A confirmed conflict, payment or release forbids another approval for this number. Use the regular renewal flow only after settlement and any required cooldown.

```js
import {sameNumber} from './same-number.mjs'

const recovery = sameNumber(options, selectedLedger)
try {
  const receipt = await recovery.inspect()
  if (receipt.state === 'missing' && await userRequestedNewReview()) {
    const plan = await recovery.review(await options.now() + 180_000_000_000n)
    const text = plan.proposed.method === 'request_asset_fee_refresh'
      ? null : await recovery.consent(plan)
    await recovery.sign(plan, shown => confirmAllVersions(shown, text))
  }
  await showReceipt(await recovery.inspect())
} finally {
  recovery.close()
}
```

The host supplies the UI, verified adapter and trusted clock described in [the renewal wallet guide](../renewals/README.md). On navigation call `invalidate()`. Use `reviewRecovery('verify', block)` and separately `reviewRecovery('reconcile', block)` for uncertain matching payments. Only an unassigned reservation allows `reviewRecovery('resume')`. Sign these plans through the same review path. Continue to inspect through this adapter after a replacement because the original wallet compares receipts only with its first local terms.

## Why a delayed message cannot pay twice

The existing canister checks ownership and the exact ledger for a renewal. A single update turn looks up the owner, asset and renewal ID before fresh admission. Exact replays return the original admission. Different terms on an occupied number conflict. A replacement has a new expiry and keeps that exact key. Even a fast client clock cannot create a second row under the same key. A missing row, a stale reply, a later refusal and a client-side timeout cannot authorize the next number.

The adapter opens a private temporary SQLite session to reuse the original client's checks, ICRC-21 encoding and approval gate. Immediately before dispatch a transaction on the original journal checks its sequence and saves the full version as an append-only action. Competing local approvals cannot pass that check together. A confirmed winning version is pinned. Further observations must match its exposed terms. Each approval has its own expiry, distinguishing versions even when gross and fee agree. The receipt exposes the selected fee only. The pool remains responsible for checking both fees at admission.

Keep the private directory and original journal secure, available and backed up. A process crash can leave cleartext temporary review directories beside the original journal. These contain no keys and are never used as authority for recovery. A malicious filesystem, signer, clock or dishonest status adapter is outside the guarantee. The adapter only manages the latest locally unresolved number for that asset. It never erases earlier attempts. Repeated losses can grow the journal and the displayed history. Eventual completion is not guaranteed.

## Local checks

Use the [pinned wallet prerequisites](../renewals/README.md#local-verification) with Node 24, RSX 0.1.5, TLC and PocketIC. Run from this directory. Review scripts first and keep dependency lifecycle scripts disabled.

```sh
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
export CARGO_TARGET_DIR="$PWD/target"
npm ci --offline --ignore-scripts --no-audit --no-fund
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir target/plan-rerun
node --test same-number.test.mjs
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir target/proof-rerun
base=../../target/candidate11/rangeswap.manifest.json
next=../../target/upgrade1112/rangeswap.manifest.json
cdk-rsx upgrade preflight --baseline "$base" --candidate "$next"
RANGESWAP_CONTINUED_ROWS=32767 cdk-rsx upgrade rehearse \
  --baseline "$base" --candidate "$next" --scenario scenario.mjs \
  --output target/keep-rerun.json
```

The model examines two versions for one owner and one asset. The native tests also cover three signed versions, wallet races and a fee refresh. The separate installed check uses a real populated local build 11 to build 12 upgrade and two locally installed ICRC peers. The harness injects transport loss before dispatch and clock skew. No live wallet or production network is involved. Bounded checks do not prove universal agreement between model and implementation.
