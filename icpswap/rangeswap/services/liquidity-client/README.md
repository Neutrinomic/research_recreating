# Wallet-funded liquidity and positions

The [client](client.mjs) implements [J9–J14](../../../SPEC.md#5-manage-liquidity-and-ownership) with the generated RSX registry and pool interfaces and independent ICRC ledgers. It follows the [pinned `depositAllAndMint`](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapPool.mo#L1823-L1951) sequence. The first successful deposit remains spendable by its owner if the second deposit or mint fails.

Two differences are deliberate. The connected owner signs each debit and mint, and is recorded as both operator and beneficiary. There is no delegated admin sweep. The ordinary RSX mint reserves each refundable excess immediately and leaves dust available. The upstream admin method leaves all excess in the pool.

## Connect a wallet

Supply the signed-in `owner` and trusted `registry` as principals. Bind the registry, pool and ledger factories to that same identity and network. `registryCall(method, ...args)` and `poolCall(principal)(method, ...args)` encode requests and decode replies with each canister's generated Wire client. `ledger(principal)` returns a Candid ICRC actor. `now()` returns network time in nanoseconds as a BigInt. See the [PocketIC adapter](scenario.mjs) for an example.

Pass the generated method tables as `registryWire` and `poolWire`. For mixed pool versions, supply `poolWire(poolPrincipal)` to select the matching table. The client chooses `submit_detailed` and `liquidity_detailed` before signing when the table advertises them. `confirm(step)` still returns the numeric code for those admissions. Use `confirmDetailed(step)` on a deposit or liquidity step to receive the reason, next action, pool fees, owner high watermark and admission time when available. Legacy updates return `{code}` through this API. A lost update response never triggers an alternate update.

If an agent wrapper throws an authenticated ledger error, supply `decodeLedgerError(error)` that returns the original Candid `{Err: variant}` for that specific typed error and returns undefined for everything else. The default treats every thrown error as uncertain. Never parse an exception message or a network rejection as proof of non-payment. Direct Candid actors need no adapter.

The wallet must securely persist `journal.read(key)` and atomic, exclusive `journal.insert(key, value)` across restarts and tabs on one network. Return null for missing keys and false for conflicting inserts. Preserve field order and BigInts. Do not reuse the journal across networks. Protect records against replacement. The scenario's temporary files are a local test fixture.

```js
import {liquidityClient} from './client.mjs';

const lp = liquidityClient({owner, registry, registryCall, registryWire, poolCall, poolWire, ledger,
  connected: () => wallet.currentPrincipal(), journal, now});
const job = 'mint-001';
const plan = await lp.start(job, {
  base:  {ledger: tokenB, decimals: 8, desired: 4000n, via: 'pull'},
  quote: {ledger: tokenA, decimals: 8, desired: 3000n, via: 'stage'},
  low: '0.995', high: '1.005', feePpm: 3000,
  expires: (await now()) + 600_000_000_000n,
});
const step = await lp.review(job);
if (await wallet.confirmStep(step)) await lp.confirm(step);
```

Only offer confirmation for the actions below that send requests. Review the saved job again after each reply, transport interruption or restart. Show the exact destination, fees, gross amount, grant, owner, beneficiary, interval, desired maxima, minimum liquidity and expiry from the immutable step before signing. An approval is valid once for that step object. Call `lp.invalidate()` on every account, network or input change. Construct a fresh client after reconnecting.

- Prices are exact decimal strings in quote units per base unit. The registry key sorts ledger **text** addresses. The plan returns token0 then token1, aligned ticks, credit and wallet costs in ledger atoms, plus the minimum liquidity calculated at the observed price. Deadlines must be within one hour.
- Each `desired` is a mint bound. The default `stage` uses existing available credit first. To cover a deficit of D it sweeps D plus the ledger fee from the owner's length-prefixed 32-byte pool subaccount. A wallet transfer pays its own fee and tops up just the missing staging balance. To use the source's independent gross amount, specify `sweepGross` on a staged leg. It must already be staged. Gross at or below the fee is skipped. Credit beyond the desired maximum remains available as `untouched`.
- A `pull` uses the pool's default account as spender. The allowance must cover D plus the transfer fee through expiry. A new approval costs one fee and checks the previous allowance. An existing grant may survive a refused pull. Recheck it and use the [wallet's revocation flow](../../test/wallet/README.md) if needed.

| Review result | Wallet action |
|---|---|
| `stage`, `approve` | Confirm a single ICRC transfer or allowance. The journal claims the request number before dispatch. |
| `deposit` | Confirm the owner-scoped pool request. Wait for the ledger receipt before funding the next leg. |
| `pending`, `reconcile` | Poll pending work. Confirm reconciliation to look up evidence for a deposit with an unknown outcome. |
| `mint`, `verifyMint` | Confirm a new mint or replay its exact saved arguments against an existing operation after a lost response. |
| `settling` | The position exists. Inspect both settlement legs. Only confirm when `repair` requests receipt reconciliation, resumption or original-fee verification. |
| `complete` | Display the position and the actual confirmed, released or dust amounts in the receipt. |
| `stale`, `refused` | Inspect the old status and any outstanding grants, staged funds and owner credits. Start a fresh job after resolving uncertainty. It will reuse available credit. |
| `walletRefused` | Show the typed ICRC refusal. Only when `retryAllowed` is true may the user separately authorize `lp.retry(step)`. A new attempt uses a distinct memo. |
| `inspectWallet` | Check wallet history. Unknown results and duplicate block references never allow retry. If sufficient staging or allowance is independently observed and `canUseFunding` is true, the owner can explicitly authorize a pool deposit with `lp.useFunding(step)`. No new top-up or approval is sent. |
| `investigate` | Stop and obtain independent evidence for the disputed operation. |

The journal bounds each owner, pool creation and funding request ID to an initial wallet signature and at most one separately confirmed retry. Separate devices need a common trusted store to coordinate. If the second attempt is also refused, this request ID cannot issue another wallet payment through the client. A user can fund the staging account or grant separately after confirming both refusals. The client can deposit existing sufficient funds after review. Evidence may never arrive for a missing reply.

## Recover the original pool after replacement

The pool creation ID scopes every position ID, wallet request and receipt. Fresh mints use the active canonical key. Saved jobs resolve the exact original creation using `pool_by_creation`. For an existing position, include `creation` in the options from the first review whenever you have it. Without that field a new position job uses the latest mapping. The [routing checks](routing.mjs) bind the ledger pair, tier, spacing, pool identity, registry and creation. Retiring and retired creations permit status checks, reconciliation and pool-authorized exits. They block new funding, increases, mints and placements.

A legacy registry table without `pool_by_creation` uses `get_pool` only if its creation and any saved address still match. If no registry table is supplied, the client assumes the creation query is available. If no pool table is supplied, it uses the original admission and status methods.

When the order worker consumes a planned request number, review returns `stale` with `takenId` and `next: 'readHistory'`. Inspect the owner's history on the recorded pool. No worker receipt is attached to the unsigned job. New plans journal each submitted deposit before dispatch. Older plans lack this marker, so the client also checks the immutable deposit and receipt fields.

## Price changes and position commands

`mintToleranceBps` on `start` defaults to `0n` and accepts at most `500n` (5%, a client limit). Missing tolerance requires an unchanged price and tick. With tolerance, both the canonical price and reciprocal must stay within the selected relative bound. The client recalculates both debits and excess amounts with exact Q96 arithmetic and rejects changed active liquidity. The signed liquidity floor is the original estimate times `(10000 - bps) / 10000`, rounded up. Show `step.quote` alongside `step.plan`. A changed quote between review and confirmation requires a new review. A later change during dispatch is constrained by the pool's signed minimum liquidity and desired maxima. The Wire command has no explicit price limit. Funding and mint calls commit separately.

Use a new job key per position command. The client reads an owner-bound `position` snapshot and saves its range, approval version, liquidity, order state, principal and unclaimed income. `lp.review(job)` returns `position` before signing. An already committed command can return `verifyPosition` after a lost reply. Confirming it replays exactly the saved request, even if a transfer changed the owner or a close removed the position. Recheck `complete` or `settling` after dispatch.

```js
const common = {
  base: {ledger: tokenB, decimals: 8},
  quote: {ledger: tokenA, decimals: 8},
  feePpm: 3000, creation: originalCreation, position: 1n, expires: (await now()) + 600_000_000_000n,
};
const exit = await lp.position('exit-1', {...common, action: 'reduce', amount: 500775n});
const review = await lp.review('exit-1');
if (review.action === 'position' && await wallet.confirmStep(review)) {
  await lp.confirm(review);
}
```

All paired amount arrays use canonical token0 then token1, including for a reversed display pair. The [position code](positions.mjs) recomputes partial principal from the exact selected liquidity and price. All collectible income is added even on a partial burn. The default signed `minimum` equals each previewed gross output. An explicit `minimum: [a, b]` must fit the preview and a zero minimum on a positive leg requires `allowZeroMinimum: true`. Show the `payouts` and `atMinimum` breakdowns, including fee, net delivery and dust.

| Position action | Additional options and effect |
|---|---|
| `claim` | Collect all income with no burn. Optional 32-byte `subaccount` under the owner. |
| `reduce` | Set `amount` to exact liquidity units, up to the whole position. Optional owner `subaccount`. |
| `cancel` | Bind the observed order ID, burn the full position and collect both legs. Optional owner `subaccount`. |
| `increase` | Supply `desired: [a, b]` from confirmed unused credit. Keep the range and sign the computed minimum liquidity. |
| `approve` | Set `other` to the transfer spender. Pass `Principal.anonymous()` to revoke. |
| `transfer` | Pass the recipient as `other`. This moves the unclaimed income too. The request includes the observed approval version. This client only signs as the owner. |
| `place` | Set the integer `limit` on a one-sided range strictly outside the current price. The preview exposes its conversion boundary. |

Exit commands remain available after retirement when pool policy permits them. The service enforces authority and minima at execution. Position reads and updates occur in separate turns. A changed snapshot invalidates local consent, but the client cannot require an atomic comparison of every snapshot field in the current Wire method.

## Reconcile a missing reply

For an unknown deposit use leg `0`. Outgoing token0 and token1 use legs `1` and `2`. When the ledger history supplies a candidate ICRC-3 block, request a separate preview. Block zero is valid. The pool verifies the original transfer against that block. A wrong hint leaves the reservation intact. Confirming the original `reconcile` step without a block continues to use the pool's receipt lookup.

```js
const check = await lp.reviewReconcile('exit-1', 2, candidateBlock);
if (await wallet.confirmStep(check)) await lp.confirm(check);
const status = await lp.review('exit-1');
```

## Return a refused payout

A settling response lists `holds` with each leg's agreed fee, current ledger fee, gross amount and available choices. `reviewFeeVerification(job, leg)` asks the pool to resume eligible work at the original fee. Where supported, `reviewFeeRefresh(job, leg)` requests a public cache refresh subject to the pool's cooldown. Neither changes the original signed fee. Confirm one choice and read the status again.

Only a confirmed fee refusal can return a held outgoing leg to available pool credit. Show the ledger and gross credit on a separate confirmation screen. Use token0 leg `1` or token1 leg `2`. A missing reply, paid leg or earlier release is ineligible. A regular settlement confirmation may verify the original fee or retry receipt lookup. It never requests this return.

```js
const hold = await lp.reviewFeeReturn('exit-1', 1);
if (await wallet.confirmStep(hold)) await lp.confirm(hold);
const updated = await lp.review('exit-1');
```

## Reproduce locally

Use Node 24, RSX CLI 0.1.5, PocketIC and TLA+ 1.7.4. Follow the [registry local build steps](../registry/README.md#rehearse-locally) to prepare the generated registry and pool builds, test dependencies and ledger fixture. Keep the absolute paths for `TLC_JAR`, `POCKET_IC_BIN` and `RANGESWAP_POOL_DIR`. On the Nix test host also set `POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib`. Inspect the [proof plan](proof/verification.toml), [funding](scenario.mjs), [position](positions-scenario.mjs) and [replacement](replacement-scenario.mjs) scenarios and their local imports before running. From `rangeswap/services/liquidity-client` run the following with a fresh output directory.

```sh
export REGISTRY="${REGISTRY:-$PWD/../../target/registry/run/build/registry.manifest.json}"
npm ci --offline --ignore-scripts --no-audit --no-fund
mkdir -p target
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir target/design-check
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir target/client-check
cdk-rsx verify "$RANGESWAP_POOL_DIR/rangeswap.manifest.json"
cdk-rsx verify "$REGISTRY"
cdk-rsx test --artifact "$REGISTRY" --scenario scenario.mjs --output target/funding-check.json
cdk-rsx test --artifact "$REGISTRY" --scenario positions-scenario.mjs --output target/positions-check.json
cdk-rsx test --artifact "$REGISTRY" --scenario replacement-scenario.mjs --output target/replacement-check.json
```

The [candidate8 results](candidate8-evidence.json) use `$PWD/../../target/candidate8` and `$PWD/../../target/registry/candidate8-pin/registry.manifest.json`. All three installed scenarios passed. The [earlier report](evidence.json) remains available for its original source hashes. The current funding and position scenarios also passed with `expanded6` and `registry/governed-frozen/verified`. The replacement scenario requires a registry with creation history and a pool with operation pages and detailed admissions.

The full local proof plan checked 162 funding states, 42 exit states, 68 creation and reconciliation states, 13 witnesses, nine deliberate faults and 14 [unit tests](client.test.mjs). These finite models assume authenticated replies and idempotent pool requests. They do not prove implementation correspondence or eventual settlement.

The installed funding run covers two wallets, exact independent sweeps, account switching, concurrent tabs, missing replies, second-leg refusal, policy and fee changes, trade-induced staleness and mint recovery. The position run covers seven position commands, a confirmed retry, repricing, a competing trade, a held payout, lost transfer reply and retirement close. The replacement run exercises a real automatic exit, wrong and correct ledger block hints, owner fee choices and a lost admission response recovered after key reuse. Both the original and new pool assigned position ID 1. The old exit left the replacement's owner request count unchanged.

These tests use local PocketIC installations and a fault-injecting ledger fixture. The wallet requires a trusted shared journal, registry and authenticated actor adapters. Production integrations and independent real-ledger qualification remain outside these runs.
