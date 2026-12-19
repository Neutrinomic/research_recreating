# Review renewals on a retired build 12 pool

A retired owner can have three different operations numbered 1. One is an ordinary request. The others are independent withdrawals of the two ledgers. **Use the original pool, owner, route and ledger together with the request ID.** The controller's [reader](stream.mjs) checks each pending operation against its physical row and attaches the missing route and asset information. A completed review never permits clearance.

Use this reader on the approved build 12 image, including a pool upgraded with an older history. Keep older images on their [corresponding reader](../retirement-stream/README.md). Historical refund and streaming readers assume the ordinary ID sequence throughout. They can reject an otherwise valid renewal. A checkpoint belongs to its reader and exact scope. Start a fresh review after an upgrade.

## Run the review

1. Confirm the retired creation independently with the original registry, including its pool, ordered ledgers, creator, fee tier and tick spacing. Pin the approved image, complete controller set and trusted network root key. Confirm the actual management version and the exact book revision from the controller's operator_health response. Never replace a retired ID by looking up its pair.
2. Use canonical principal text. Pass creation, version and revision as BigInt. The network and Wasm pins are lowercase SHA-256 hex. Set focus to one owner to request that owner's private extract. Omit it for totals and open items alone.
3. Give this review a private random 32-byte key. Keep it separate from checkpoints. The client must authenticate the controller, attribute the query replies to this pool and enforce timeouts. Its identity fields and the status result are checked at both ends of each chunk. See the [local adapter](scenario.mjs) and [transport contract](../retirement-stream/README.md#start-and-resume).
4. Store the returned checkpoint atomically after each successful pause. A transient failure allows the same sealed checkpoint to be retried. Discard progress if authority, deployment, scope or book changes. Never use a partial report. Use one writer and keep the Node runtime fixed. A checkpoint contains private owner data inside a version-specific AES-256-GCM envelope. The maximum size is 4 MiB.
5. The reader calls only queries and a management status observation. Checkpoint storage, owner communications and explicit wallet or controller decisions belong to the caller. Even when all totals are zero the book cannot establish absence of late, staged, disputed or external claims.

```js
import {reviewChunk} from './stream.mjs';

const scope = {
  network, pool, registry, creator, creation, ledgers, tier, spacing,
  controller, controllers, wasm, revision, version, focus, after: 0,
};
const result = await reviewChunk(scope, client, {
  key, checkpoint: priorCheckpoint ?? null, maxPages: 256,
});
if (result.state === 'paused') {
  await privateStore.replaceAtomically(result.checkpoint);
} else {
  displayPrivateReport(result);
}
```

A chunk reads 1 to 4,096 data pages, defaults to 256 and repeats management and book observations. Completion includes an empty terminal inventory probe. The report's `obligations.rows` contains at most 16 open operations in physical order after the exclusive one-based cursor `after`. For more descriptions start a new review at the same pins with `after` set to the last report's non-null `obligations.next`. This intentionally rechecks the entire book, even when viewing a later window. Counts, totals and the one-owner extract cover the entire book. A changing pool may require a restart. No atomic cross-query snapshot or unconditional progress is claimed.

## Handle an owner's claim

Share **only** the matching `ownerSlip` with that owner. It is null if no owner was selected or registered. Unregistered staging can still exist. The extract preserves the [ordinary refund](../refunds/README.md) fields and adds network, ordinary ID exhaustion, position and order counts, separate renewal highs and the latest renewal per ledger. The held flag covers restricted exit, incoming funds, pending operations and live positions or orders. An unheld extract alone never authorizes payment.

| Observation | Action |
|---|---|
| An ordinary withdrawal needs attention | Use its ordinary ID and the existing owner journal. A route 5 fee hold has a separate owner release procedure. Never pass a renewal number to the ordinary retry or return endpoint. |
| Ordinary numbers or protected withdrawals are exhausted | Check the selected ledger with the [renewal wallet](../renewals/client.mjs). Only its fresh owner-specific capacity reply can establish readiness. A new withdrawal needs explicit owner consent, current fees, a fresh deadline and the entire eligible credit above the fee. |
| A renewal was already submitted | Use `wallet.inspect(label.ledger, label.id)` on the owner's original wallet. Match the pool, registry, creation, owner, ledger and request number first. Compare the gross, fee and receipt with the labelled output. The controller's book reports sent as state 2 even when Takt reports blocked as 3. |
| Reserved, sent or disputed | Keep the gross reserved. A reply can be lost after the ledger paid. Inspect and reconcile the existing request. The operator can supply a verified block to the controller-only `assist_reconcile_renewal_at(owner, asset === 0, id, block)` after independent checks. The reader never invokes it. |
| Refused, including BadFee | State 5 has already released the full gross. There is no route 7 fee hold. Refresh a stale fee separately. Observe the 900-second cooldown, recheck capacity and obtain new consent for any later attempt. |
| Paid | State 4 consumes gross once. The recipient receives gross less the agreed fee. A paid block is scoped to its exact ledger. |
| Available credit at or below the current fee | Keep the dust available. It cannot fund a renewal at this fee. Late staging and return-journal obligations require their own investigation. |

## Checks and boundaries

The [lane validator](lanes.mjs) verifies ordinary IDs independently of both renewal sequences. Ordinary IDs can skip and must finish at the owner's recorded high, even at the maximum unsigned 64-bit value. Each asset's route 7 sequence starts at one and advances by one. The validator requires at least eight earlier route 5 withdrawals on that side after the 32,768-row prefix, a released predecessor of equal gross, decision 6 and a single above-fee output. There can be no pending funding or live positions on a renewing owner. The final available and reserved amount on each renewed asset must match its latest outcome. No additional ordinary activity may follow except withdrawal of the other still-ordinary asset.

The inventory omits admission mode, creation timestamp and the original consent. Eight earlier withdrawals are necessary evidence. The canister enforces which were protected, full available balance at admission, fresh fees, consent terms and cooldown. An authenticated reader cannot reconstruct these facts solely from historical projections.

The original [accounting validator](../retirement-stream/book.mjs) receives each physical cursor as a private increasing key after the original IDs have passed separate checks. A validated renewal uses the same economic roles as a withdrawal. The independent index must match two ordered SHA-256 digests. One covers cursor, owner and actual request ID. The other binds the cursor, owner, decision and economic legs, including paid blocks. The index omits asset and route, so the inventory at that cursor supplies them. The reader authenticates neither ordinary query transport nor ledger receipts on its own.

On each ledger, confirmed funding net less paid gross equals inventory plus available and reserved funds. Reserved gross includes unresolved payments. Released and dust history never add credit a second time. The renewal paid, pending and released totals are subsets of the book totals. The separate recovery scan checks all physical return pages, including empty continuations. Staging balances remain unobserved.

| Limit | Enforced bound |
|---|---|
| Ordinary, LP and original protected withdrawal rows | At most 1,075,536 combined, scaled down for smaller declared owner and LP limits |
| New protected rows | First eight per owner and asset, at most 65,536 |
| New shared rows | At most 65,536 across all owners, independent of unused protected rows |
| Physical operations | 1,206,608 |
| Rechain records | 4,524,288 |
| Owners and live positions | 4,096 and 10,000 respectively |

## Evidence

The [design check](target/design/report.json) explored 102 distinct states with eight reachability witnesses. Nine fault controls failed as intended. The [TLA+ model](proof/Renewals.tla) abstracts one owner, two assets, one protected attempt standing for eight, one shared slot and one interruption. It covers finite safety and excludes universal correspondence, ledger truth and eventual delivery.

All 11 [unit checks](target/checked/units.log) passed. The cases include agreement with both historical readers before renewal, held and disputed payments, duplicate and detached numbers, cross-ledger mistakes, altered original request IDs in the independent index, authenticated resume and separate allocation bounds.

The [generated scale checks](scale.mjs) stream decoded DTOs under a 48 MiB V8 old-generation limit. One scan fills all 1,206,608 operation rows. Another has 1,206,560 rows and 10,000 positions on an owner who did not renew. The [recorded runs](target/checked/scale.log) completed 75,669 and 76,291 inventory pages respectively. Both resumed immediately before the final 16-row page, checked the empty tail and reconciled the obligations and return indexes. The larger sealed checkpoint was 1,306,331 bytes. These measurements exercise the reader. They establish neither reachable market histories nor production throughput.

The [complete offline plan](target/checked/report.json) passed. The [PocketIC KEEP rehearsal](target/checked/installed.json) used [the canonical build 11 seed](../../test/renewal/terminal.mjs), two installed fixture ledgers and a simulated registry principal. It retired the upgraded pool with 32 owners, 32 live positions held by other users, 32,784 ordinary requests and an owner at the maximum ordinary ID. The [two scans](target/checked/installed.log) each covered 2,054 inventory pages.

- Renewal 1 on ledger 1 received BadFee and released all 4,000 atoms. Renewal 1 on ledger 0 remained reserved for 4,000 despite ledger delivery. The sole open row matched cursor 32,786.
- The controller could not reconcile the wrong owner, side or block. The genuine receipt reconciled once. A changed revision rejected the stale checkpoint. After a fee refresh and cooldown, the simulated owner submitted renewal 2 on ledger 1.
- The final 32,787 requests included one paid gross per ledger, each at ledger-local block 2. Both reservations and both available balances were zero. Clearance stayed disabled.

The installed path uses the build 11 to 12 KEEP image. The [build-time verification](../../target/verify-upgrade1112.log) and [upgrade preflight](target/preflight.json) agree on the prepared successor hash. The build directory was restored to the older source after preparing the successor. A new standalone verify against that original path reports changed source. The [separate replay procedure](../renewal-audit/README.md) describes the frozen successor source and historical receipts.

## Reproduce locally

Review the [plan](proof/verification.toml), [dependency pins](proof/dependencies.sha256), [tests](renewals.test.mjs), [generator](fixture.mjs), [scale runner](scale.mjs), [scenario](scenario.mjs) and all imported scripts before execution. Use CDK RSX 0.1.5, Java 21, TLC 1.7.4, Node 24 and PocketIC 16.1.0. Provide both verified build manifests, matching images and generated clients, and the fixture ledger at the pinned paths. Prepare the sibling retirement-stream, refunds and upgrades dependencies and the parent test dependencies from their respective lockfiles with lifecycle scripts disabled. Set absolute TLC_JAR and POCKET_IC_BIN paths. From this folder run

```sh
set -eu
mkdir -p target/tmp
export TMPDIR="$PWD/target/tmp"
run=$(mktemp -d "$PWD/target/run.XXXXXXXX")
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$run/design"
sha256sum --check proof/dependencies.sha256
cdk-rsx verify ../../target/candidate11/rangeswap.manifest.json
cdk-rsx upgrade preflight --baseline ../../target/candidate11/rangeswap.manifest.json --candidate ../../target/upgrade1112/rangeswap.manifest.json
npm ci --offline --ignore-scripts --no-audit --no-fund
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$run/checked"
```
