# Owner-signed retirement refunds

This local Node 24 client implements the refund process in [J22](../../../SPEC.md). It uses the original retired RangeSwap canister, the controller's [retirement inventory](../../verification/retirement/README.md) and each owner's existing authenticated withdrawal and reconciliation methods. The [example operator report](operator-example.md) contains only synthetic PocketIC accounts.

## What changes from ICPSwap

In the upstream recovery actor a controller can disburse another user's preserved credit. Here the controller reads a private inventory and can check staging for a specified principal. Only the owner can submit a withdrawal. The destination is always that owner's default account. The operator never receives an owner key or approval. Both roles use separate, fixed identity adapters.

- Each token has its own durable request and outcome. A report showing both original balances after interruption gives no authority to send either leg again.
- A reported available balance at or below its transfer fee remains spendable credit. Dust is a subset of available funds. It generates no withdrawal.
- A live position, associated order, pending funding, unsettled payment or policy hold stops the client's refund process for that owner. The owner resolves the original operation, cancels orders or exits liquidity separately. The client never burns a position or combines different owners' funds.
- The operator can observe a late deposit even from a principal without a pool account. Use the original canister's separate owner-signed staging return for those funds. The report never folds staged value into the default vault.
- The code has no sweep, recycling, controller transfer or registry-clearance operation. A local scan cannot enumerate every possible direct transfer. Even a zero balance leaves `canClear` false.

## Operator

Pin the original canister, registry, creation number and both token principals in canonical pool order. Bind `controllerCall(method, ...args)` to that exact canister's generated Wire client under a controller identity. The only methods the inspector calls are `retirement_inventory` and `retirement_staging`.

```js
import {inspectPool, markdown, ownerSlip} from './inventory.mjs';

const identity = {pool, registry, creation: 5n, ledgers: [token0, token1]};
const report = await inspectPool(identity, controllerCall, {probeOwners: [owner]});
const operatorText = markdown(report);
const slip = ownerSlip(report, owner);
```

Keep the report private. Give each owner only their own slip. Preserve bigint atoms, revisions and nanosecond times. Each page contains at most 16 records. The inspector checks the original IDs, fixed revision, cursor continuity, counts, owner indexes and per-asset reservations. It reads the revision again after staging probes. A failed scan produces no actionable extract. Repeat with a fresh first page. A scan defaults to 8,192 pages and can probe up to 64 named principals. Stage observations are independent ledger reads with a sample interval. Missing reads stay unknown and omitted probes stay unobserved. Historical refusals can remain visible after a later successful withdrawal.

## Owner

Use an immutable wallet adapter exposing `principal`, `canisterId` and `call(method, ...args)`. Expose the prepared Wire bindings as `wallet.wire` or return an explicit boolean from `wallet.supports(method)` for newer functionality. The adapter must authenticate every update as the wallet owner and keep the original pool fixed. `approve` is the application's local review callback. The wallet adapter performs the actual signature. In the PocketIC test the harness supplies those authenticated caller principals. This client contains no key store or live-network configuration.

```js
import {refundRunner} from './runner.mjs';

const runner = refundRunner({identity, owner, actor: wallet, now: nowInNanoseconds,
  directory: privateJournalDirectory});
const expires = await nowInNanoseconds() + 600_000_000_000n;
const attempt = await runner.authorize(slip, expires, approve);
const history = await runner.history();
```

Show the owner, original pool, ledger, gross, fee, net, default destination, exact request ID and expiry in `approve(plan)`. Only a literal true approves the displayed request. The runner rechecks the owner-derived subaccount, retirement, policy, balance, positions, request number, current fees and book revision before sending. The remote pool independently checks its caller, policy, fees and available funds. The revision is a local review check. A competing update can land between a query and admission.

One authorization selects the first eligible unpaid token and requests its full available amount. A null result means declined consent or no eligible token. Refresh the operator scan and get fresh consent for the next leg. Keep one private directory per pool, creation and owner. Use a single local filesystem supporting atomic hard links and directory fsync. The runner syncs a new, non-overwriting record before each send. Concurrent processes cannot both acquire the same sequence. Preserve the journal across restarts. It contains sensitive account data and no private keys. It assumes trusted local storage and is not tamper-proof.

| Last recorded state | Next action |
|---|---|
| intent, pending | Reopen the same directory and call `await runner.recover(asset)`. An absent operation after a disconnect keeps the intent open. Investigate the original request with the ledger and pool. |
| unknown | Supply the exact candidate ledger index through `await runner.recover(asset, block)`. The pool verifies the original transfer. Read again until the book records a final state. A wrong or missing block cannot authorize a retry. |
| fee-hold | Confirm the original BadFee release, request a fee refresh and obtain new consent as described below. |
| disputed, conflict | Stop and investigate contradictory evidence. The client creates no replacement. |
| paid | Preserve the receipt, including block zero. This job never submits another withdrawal for that asset. |
| refused, declined | Only a final release or explicit no-admission result permits a fresh attempt. Rescan, confirm the restored amount and review new terms. A conflict or retired number never qualifies. |

The journal binds one two-token refund job. After completion a later unrelated claim needs its own review. Never use a fresh directory to escape a missing receipt, a conflicting request or a stale journal. The client does not guarantee eventual delivery.

## Recover a fee refusal

When available, the runner uses `submit_detailed` and stores the admission reason, fee pair, high-water mark and time on the admission event. Older clients keep `submit`. An interrupted detailed call never falls back to another update. For a ledger hint, `recover(asset, block)` first uses `verify_receipt` when advertised. `runner.verifyReceipt(id, leg, block)` checks an index separately without recording a settlement. A matching hint is still subject to the pool's evidence checks and the runner rereads the owner operation.

The [recovery methods](recovery.mjs) require the original canister and registry, creation number, both pinned ledgers, the wallet's caller-derived staging address and permission to exit. There are three separate decisions after a ledger changes its fee.

1. For a confirmed fee hold, inspect `await runner.previewReturn(id, leg)` and call `await runner.returnRefused(id, leg, approveRelease)`. Leg 1 is the withdrawal output. For LP operations legs 1 and 2 correspond to tokens 0 and 1. This also handles a pre-existing obligation on this owner's original pool. Review the ID, leg, gross, original fee and owner credit destination. The pool must confirm a definitive unassigned BadFee. A timeout, ambiguous reply, dispute or stale worker cannot justify this action. If the response disappears, read the original operation and call `recover(asset)` for an existing journal entry before proceeding.
2. Once released, ask the owner to authorize `await runner.requestFeeRefresh(approveProbe)`. Only the pool reads the two configured fees. A declined confirmation returns null. A refused or rate-limited update returns false. The pool has a shared one-minute probe cooldown. Keep waiting for a confirmed refresh. The runner records the refreshed fee pair and revision. Neither this step nor returning a refusal can send a withdrawal.
3. Refresh the inventory, issue a new owner slip and present the new gross, fee, net and expiry to the owner. Call `authorize` only with a fresh review callback. If the available amount is at or below the revised fee it stays as dust.

## Return a late pair deposit

The owner can have no pool account at all. Use the same identity and journal directory. Staging and normal withdrawals have separate request sequences and journal entries.

```js
const preview = await runner.previewStaged(asset, expires);
const request = await runner.authorizeStaged(asset, expires, approveStaging);
const latest = await runner.recoverStaged(asset, candidateBlock);
```

Choose asset 0 or 1 only. Show the original pool, owner staging subaccount, exact ledger, full staged amount, fee, net receipt, default owner destination, request number and expiry. The runner checks the actual ledger balance and fee again after confirmation. The pool revalidates the signed terms before sending. Each call consumes the applicable staging quota. A preview at or below the fee returns null. Unavailable reads, pending inbound funding or changed terms stop the process.

A lost reply leaves the saved intent intact. Invoke `recoverStaged(asset)` to read status and supply an optional block index to reconcile. The canister verifies the full transfer and the runner reads the same request back. A missing row, wrong index, disputed block or other owner's result never authorizes another send. The runner can adopt a live request already recorded by the same owner through another wallet. Only the original staging source and owner's default account participate. A later top-up requires a separate preview and a higher staged request number. The pool keeps the latest staged request per owner and ledger, so retain the local journal across recoveries.

## Verify locally

From the project root, prepare the pinned ledger fixture and test dependencies as described in [the ledger guide](../../peers/ledger/README.md). Set `TLC_JAR` and `POCKET_IC_BIN` to the local tools. Review the [plan](proof/verification.toml), [unit tests](refunds.test.mjs), [installed scenario](scenario.mjs) and its imported helpers first. Use a fresh output path and a verified matching prepared artifact.

```sh
cd services/refunds
npm ci --ignore-scripts
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir target/model-run
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir target/client-run
cd ../..
cdk-rsx verify target/candidate8/rangeswap.manifest.json
cdk-rsx test --artifact target/candidate8/rangeswap.manifest.json \
  --scenario services/refunds/scenario.mjs --output services/refunds/target/rehearsal-current.json
```

The first model checks two sequential assets, one owner, one operator and at most two attempts per asset. TLC explored 172 states, reached five witnesses and caught three controls. The recovery model explored 35 states and six witnesses. It caught all three controls for an unjustified release, reused consent and a foreign block hint. The unit tests check revision changes, incomplete scans, missing evidence, competing writers, account switches, edited consent, fee holds and disputes. The separate installed scenario interrupts both an admission and a payment, reconciles the second payment from an exact ledger block, and retries a different owner's proven refusal only with a fresh request. It also checks LP and order holds, fee-sized dust and a late staging transfer. Candidate 8 additionally checks a refused 90-atom exit with renewed consent and a staged return of 77 gross after both admission and payment replies were lost. The original scenario still passes on expanded4 and expanded6. Those clients skip the additional methods they lack. This is finite evidence under a trusted local transport and ledger fixture. The client does not certify external balances or establish universal implementation correspondence.
