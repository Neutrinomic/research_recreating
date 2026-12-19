# Wallet helpers for RangeSwap

The modules run with Node 24 and the dependencies pinned in [the test package](../package.json). They cover the client side of [J1–J9 and J17](../../../SPEC.md). Amounts cross the UI boundary as unsigned decimal text. Token atoms, nanosecond timestamps, requests, ratios and Wire price limbs use `bigint`. Ticks, decimals, tiers and status codes are small integers.

## Withdraw while the second ledger is unavailable

Use [singleAssetExit](single-exit.mjs) for available credit in an activated market. Pin the **original** pool, registry, creation number and token principal. Use the same signed and authenticated adapter for each read and update. This path pays only the owner’s default account. The ordinary wallet supports subaccounts.

```js
import {singleAssetExit} from './single-exit.mjs';

const exit = singleAssetExit({owner, pool, registry, creation, input, call, ledger, now});
const plan = await exit.review({id, gross, expires});
```

Show the owner, original pool, selected token, gross in atoms, both cached fee fields and the observed fee. For `refreshAssetFee` display `retryAt` in nanoseconds and obtain permission for the refresh alone. A refresh has no payout. After confirmation with `exit.confirm(plan)`, request a new review. For `withdraw` show the net and destination before asking the user to confirm that plan. The helper never calls the other ledger. A changed cached fee on either side invalidates review. Query the original receipt with `exit.lookup(id)` after submission or reply loss. A missing row alone cannot establish failure. Never start a second request to resolve a lost response.

Discard pending plans with `exit.invalidate()` when switching accounts or networks. Confirmation consumes a plan before awaiting. Plan identity is in-memory and the host must retain pending requests through reloads. See the [outage rehearsal](single-exit.scenario.mjs) and [bounded model](../../verification/single_exit/proof/SingleExit.tla).

## Connect and preview

`call(method, ...args)` calls the generated Wire method on the selected pool, and `ledger(principal)` returns a Candid actor for that exact ledger. Bind both to the same signed identity and network. Pin the registry and check that the selected pool and token principals are trusted. A consent preview gives no transfer authority. [The installed scenario](scenario.mjs) supplies these adapters through PocketIC.

```js
import {wallet, resolvePool} from './wallet.mjs';
import {pair} from './prices.mjs';
import {route, maxInput} from './accounting.mjs';

const market = pair({ledger: base, decimals: 8}, {ledger: quote, decimals: 6}, 3000);
const selected = await resolvePool(registryCall, market);
if (selected.state !== 'active') throw new Error(selected.state);
const pool = selected.pool;
const w = wallet({owner, pool, call: callFor(pool), ledger, now, expectedPair: market});
const view = await w.read();
const expires = await now() + 600_000_000_000n;
const token = view.tokens.find(t => t.id === base.toText());
const max = maxInput(route.pullSwap, token, expires);
const plan = await w.preview({
  id: view.high + 1n, input: base, amount: '0.00001000', expires,
  route: route.pullSwap, slippageBps: 50n, partial: false,
});
```

Show the owner, pool, spender, ledger IDs, staging subaccount, destination, input, funding cost, effective amount, fee, residual, minimum and expected net receipt before confirmation. `maxInput` calculates a funding limit only. `preview` checks the current quote for swaps. Full-only execution is the default. Setting `partial: true` permits partial fills. A minimum of zero also requires `allowZeroMinimum: true`. `minimum` in output atoms overrides the proposed basis-point minimum.

- `plan.budget.action` is `stage`, `approve` or `null`. If present, let the user separately authorize `await w.fund(plan)`. This sends one ledger request and returns its block. Approval costs assume the same fee as transfer, as in the fixture. The remaining grant can be revoked using `await w.revoke(await w.read(), base)` after showing the exact allowance and fee. Revocation invalidates the plan.
- For a full-only quote the client uses `quote_for_all`. A capacity refusal carries `maximum` in atoms. The `strictQuotes: false` option supports older pools. A quote never reserves a price.
- On consent call `await w.submitDetailed(plan)` once. The result includes `code`, `reason`, `next`, `fee0`, `fee1`, `high` and `now`. Code zero means accepted or replayed. Inspect status for settlement. The older `w.submit(plan)` returns only the number. Use one method per submission.
- If preview or confirmation fails with `code === 'stale_fee'`, show `fees` with each ledger, cached fee and current fee. On request call `await w.refreshFees()`. This invalidates old plans. When `current` is true preview again and request new consent. A global one-minute cooldown can defer reads. No refresh changes a signed amount.
- Use `w.invalidate()` when editing the request and discard the client on account, pool or network changes. A sent ledger operation can still finish. If an approval, top-up or submission loses its reply, inspect allowance, staging, ledger receipts and the owner operation before another attempt. The helpers never automatically repeat a payment.
- `w.status(id)` returns the recorded outcome or `null`. Use `w.history(after, limit)` with the last returned ID for the next page. Keep each leg visible until settled. For `next === 'reconcile'` call `call('reconcile', id, leg.index)` and recheck status. For an eligible unsent reservation use `call('resume', id)`. For a confirmed fee hold, check the original fee or review `await w.reviewFeeReturn(id, leg.index)`. Show the owner, ledger, original fee and gross. After confirmation call `await w.returnRefused(plan)` once. The credit goes to the pool balance. Read the status and balance again even if the response is lost. An unknown payment cannot use that path. Investigate conflicting evidence separately. Credit at commit or release is historical. Check `w.read()` for spendable balances.
- For a trusted ledger outside the pair, `w.previewRecovery(ledgerId, id, expires)` probes the entire staged balance and counts against the pool quota. After confirmation call `w.recover(plan)`. Inspect the raw return code and state. For an ambiguous response query `mistransfer_status` and recover using `reconcile_mistransfer`. No funds go to a different owner.

For labeled history, create `ownerHistory({owner, pool, call})` from [history.mjs](history.mjs). Each page reads up to 32 rows in one call. The reader distinguishes manual and automatic liquidity exits and returns an explicit missing state for an absent ID. See [position actions and recovery](../../services/liquidity-client/README.md) for J9–J14.

## Recover a wallet funding request after reconnecting

The [optional funding client](funding.mjs) adds a private Node 24 SQLite [journal](funding-journal.mjs) to the same wallet API. Use it for every staging transfer and approval in the application. First provision a file in a trusted, private directory with `openFundingJournal(absolutePath, {create: true})` and close that handle. Reopen the same file on every start. Opening a missing file fails. Never replace a lost journal with an empty one to retry a payment.

```js
import {fundingWallet, openFundingJournal} from './funding.mjs';

const journal = openFundingJournal(absolutePath);
const w = fundingWallet({network, journal, owner, pool, call, ledger, now, readVerifiedBlock});
const pending = w.pendingFunding();
const recent = w.fundingHistory(0n, 16);
const original = w.fundingStatus(requestId);
```

Pin a stable network name and the same authenticated actors. Every participating process must share the same database. Protect it against rollback, concurrent external modification and deletion. It stores transaction details in plaintext. Close the handle with `journal.close()` after the wallet finishes. The base wallet, independent devices, revocations and other ledger clients have no durable funding record in this journal.

Use the normal `preview` and `fund` flow. The ledger timestamp is checked at confirmation and must fall between the quote time inclusive and expiry exclusive. Before signing, the journal commits the owner, pool, ledger, requested intent, exact amount, fee, timestamp, memo and destination or spender. Only one unresolved request is allowed per network, owner and pool across both ledgers. Every funding ID can be used once. Another client's intervening funding invalidates an older funding preview.

After a reconnect or a failed call, inspect `pendingFunding()` and `fundingStatus(id)`. A missing local record or a missing pool operation cannot establish nonpayment. Page through `fundingHistory(after, limit)` using the last row's `sequence` and a limit of 1–32. Each entry includes an actor and next action. For an approval, `amount` is the allowance and `walletDebit` is the approval fee. For staging, `walletDebit` includes the transfer amount and fee. Treat both as proposed charges until confirmed.

- **Uncertain.** Keep the original marker even if the request expires or balances change. A duplicate or missing response cannot clear it. Call `await w.reconcileFunding(id, blockIndex)` only with evidence for this transaction. Block zero is valid.
- **Confirmed.** An authenticated success or matching receipt records the block. Check `w.status(id)` for the separate pool operation. If the pool request has yet to be sent, refresh the preview, inspect the current funding and price, then ask for consent to submit.
- **Refused.** An authenticated original reply showing insufficient funds, a bad fee or a changed expected allowance permits a fresh preview under a new ID. Review the refusal and the new terms first.

Supply a trusted `readVerifiedBlock(ledgerText, blockIndex)` that authenticates the network, ledger, block and archive provenance. It returns `{network, ledger, id, block}` with the raw ICRC-3 value. The helper checks the index and exact signed fields using the local ledger's transaction encoding. Unsupported encodings and unavailable proofs keep the marker open. The [PocketIC scenario](funding-scenario.mjs) trusts its installed fixtures. It does not authenticate live ledger certificates. See the [bounded checks and limitations](../../verification/wallet_funding/README.md).

## Price and liquidity helpers

`initialPrice(market, price)` accepts quote tokens per base token and returns the canonical tick and three little-endian Q96 limbs. `range(market, low, high)` handles inversion, decimal normalization and outward alignment. `mintCosts(words, ticks, [desired0, desired1])` quotes the liquidity, rounded pool debit and excess in canonical order. `payout(excess, fee)` separates wallet receipts from spendable dust. Confirm the price, minimum liquidity and balances again before minting.

## Verify locally

Run from the RangeSwap directory after preparing the two ledger fixtures, dependencies and application artifact. Use a fresh output path and the same PocketIC environment as the main suite.

```sh
node --test test/wallet/*.test.mjs
cdk-rsx test --artifact target/checked/rangeswap.manifest.json \
  --scenario test/wallet/scenario.mjs --output target/wallet-rehearsal.json
```

The [unit tests](wallet.test.mjs) exercise decimal and tick boundaries, registry responses, per-route maxima, delayed quotes, policy changes, reservations, LP leg identities and foreign-token consent. The installed scenario covers all six ordinary routes with two independent ICRC ledgers, a lost reply and block-zero recovery. For the early single-range image it opts out of `pool_terms` and skips the foreign-ledger scenario. On images exposing these endpoints it also reads caller policy and exercises an approved foreign-token withdrawal. Registry selection is tested with a local response double. These tests make no claim of production ledger conformance or certified data verification.
