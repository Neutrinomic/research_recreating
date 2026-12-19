# Custody, cancellation and operator rehearsals

The local exchange runs on PocketIC with test principals. All transfers use valueless tokens. The [journey register](../PARITY.md) tracks which parts of the [reference contract](../MULTIDEX.md) the evidence covers. Public release remains on hold.

## Cancelling after a partial fill

The previous desk showed a network error and left the Cancel button enabled when a response was lost. The [updated desk](../exchange/client/desk.js) keeps the order visible with **Cancellation unconfirmed** and disables that action. **Check status** reads the original pair and key. Each cancellation is stored separately from a spending request. Only the matching review can remove its [saved cancellation](../exchange/client/consent.mjs).

| What was lost in Chromium | Observed after recovery |
|---|---|
| [Cancellation succeeded](../verification/cancel-reply.mjs) | One ckSOL filled at 100 ckUSDC, one ckSOL cancelled, buyer fee 0.1 ckUSDC. The buyer had 149.90 ckUSDC available. |
| [Another trade filled the remainder first](../verification/cancel-reply.mjs) | Two half-ckSOL fills at 100 and 101. The buyer paid a combined fee of 0.07525 ckUSDC. No quantity remained to cancel. |
| [Request lost before dispatch](../verification/cancel-open.mjs) | The unrelated payment retained its own key. A status read kept 10.01 ckUSDC reserved. Only a new review could send the cancellation. One cancellation and one payment reached the exchange. |

Both terminal cases survived reload, selection of another account and a different market. The [cancellation model](../verification/cancel/README.md) checked 8,469 states, 20 witnesses and 20 deliberate faults. It assumes serialized local storage changes and trustworthy responses. It uses a two-lot example. The browser case where a fill wins uses two half-lots and checks the corresponding fees separately. Neither exercise establishes real wallet authentication or cross-device recovery.

## When can the customer spend again?

| Case | Result on installed canisters |
|---|---|
| [Cancel or match at expiry](../verification/deadline-race.mjs) | Each of eight sequences starts with a partial fill at four seconds. The five-second order can finish one nanosecond early. At equality and ten seconds late the remainder cannot match. A delayed cleanup can still tie up funds. Both inbound calls and resumed Reactor dispatch release the correct hold. The test spends seven released holds and retries the original commands. |
| [Cancel or dispatch a withdrawal](../verification/exit-race.mjs) | From 250 ckUSDC the buyer spends 100.1 and reserves 101.101 for the remaining bid. With 48.799 available and a 0.001 fee, the largest net payout is 48.798. The scenario fixes each possible admission order, then submits both operations in one round. The winner must agree with the receipt, ledger and remaining balance. Reusing the slot preserves all three retired receipts for the right owner. |
| [Ledger fee changes](../verification/fee-change.mjs) | The same pinned ckUSDC ledger upgrades twice. Its 1,000-atom fee changes to 2,001 and back. A first definitive refusal restores the gross debit. A new fee refusal on a retry cannot disprove an earlier payment. A complete history scan after the cutoff permits release. Three payouts succeed and the final reserve and claims are zero. |
| [Two opposite accounting differences](../verification/shortfall.mjs) | A paid withdrawal awaiting posting and another customer’s uncredited deposit can cancel out in the total. Both transfers still need separate receipts. An induced shortage on retry freezes ckUSDC without stopping a BTC exit. Restoring backing alone does not release the original lock. The closed history proves absence before the 10 ckUSDC return. The operator must repair and explicitly reopen. |
| [Mixed obligations during KEEP](../verification/keep-mixed.mjs) | One expired BTC hold releases while an ETH bid and a separate withdrawal lock survive. A new order cannot spend the reserved payout. Retrying key 50 for two different owners delivers one payout each. |
| [Lost acknowledgement through KEEP](../verification/keep-intent.mjs) | Both traders use key 7. The first reply stays unread through a partial fill, cancellation and restart. Replaying the original input at exact expiry returns identical bytes. Changed amounts conflict. No fee, fill or reserve moves on replay. The API exposes the venue revision and final order fields. A per-order revision is still missing. |

These are controlled histories on a continuous book. The reference oracle’s staged cancellation windows are separate. The two KEEP cases reuse the same image. The [maker migration](MAKER.md) exercises the earlier change in storage layout.

## C-05 on an isolated treasury

The [simulator](../operations/fuel.mjs) keeps an operator account independent of exchange balances and fee accounting. The [PocketIC scenario](../verification/treasury.mjs) sends one gross test ICP on each of two independent ICRC ledgers. Both return block 4. Each recipient subaccount receives 0.9999 ICP after the fee. The one test ICP backing the customer’s spendable balance stays in the reserve throughout.

The driver drops one simulated notification reply per ledger and delivers two successes in reverse order. Six notification attempts yield two lifetime credits totaling 28 synthetic cycle units. No notification sends another payment. On the second transfer the driver withholds the ledger reply. Automatic and manual spending stay blocked. Evidence from the wrong ledger and a delayed response for the first block cannot clear the second obligation. The exact receipt on the original ledger permits progress.

The [operator tests](../operations/fuel.test.mjs) exercise cooldowns, the age alarm, daily allowance, controller decisions, an unknown freezing limit and the 2% stage-one quote request. The [bounded model](../verification/fuel/README.md) checks 5,472 states, 19 witnesses and 26 deliberate faults using IC rules, call outcomes, ICRC ledger and Rechain semantics. A stored positive receipt and an idempotent minting service are assumptions. The host simulator has no live CMC route or persistent operator account. It cannot execute a purchase, prove non-execution of an uncertain transfer or recover a refused notification automatically.

## Evidence for this build

The [operations manifest](../exchange/artifacts/operations/exchange.manifest.json) binds 225 [application inputs](operations-sources.tar.gz). Its SHA-256 is `22ccac4672da7118c25755454fbf74cdb48bf1f99c0cb8ef3038b942fc83bda4`. The client changed and the canister Wasm matches the [previous build](SESSION.md). The [combined evidence](operations-release.json) matches every retained [case receipt and observation](operations-cases.json) from this run.

- 96 Rust tests, 21 client tests, six operator tests and ten checks of the review gate passed.
- 26 fresh installations and ten KEEP rehearsals passed, including one expected rejection. Fourteen recovery traces produced 86 checked observations in Rust.
- The [separate workload](operations-workload.json) used 14 disposable installations. All 1,152 timed orders completed with 576 fills, zero refusals and zero timeouts. Sampled order, cancel, replay and sweep operations made zero outbound calls. An ordinary payment used one ledger dispatch and one timer self-dispatch. Wallet calls are separate. These short runs establish no sustained throughput guarantee.
- The [settlement specification](../exchange/src/workflows/settlement/SettlementSafety.tla) explored 31,552 application states. The proof is conditional on 11 assumptions. Correspondence with the full implementation remains unresolved.
- The [strict review](../PARITY.md) blocks release. Seven cases are verified locally, 81 have partial coverage and 18 remain open. Local verification of C-05 applies only to the isolated simulation.

## Reproducing the checks

Use the [local prerequisites](../exchange/README.md) and supply the pinned tools. Run from the workspace root with `CHROMIUM_PATH` set to the Chromium executable. All installations, upgrades and ledger requests stay inside disposable PocketIC instances. The scripts use the matching CLI and SDK in the existing lock file.

```bash
manifest=artifacts/operations/exchange.manifest.json
bash multidex/verification/check.sh --check
bash exchange/check.sh "$manifest"
bash verification/paths.sh "$manifest"
python3 verification/record.py "$rehearsal" "$additional" "$fresh_observations"
bash verification/check.sh "$core_run" "$rehearsal/design" "$rehearsal" --measure "$additional"
python3 coverage/check.py --require-verified
```

The first three scripts print the paths for `core_run`, `rehearsal` and `additional`. Use a new filename for `fresh_observations`. Do not replace reviewed evidence with an unreviewed run. The last command deliberately returns 1 while any requirement lacks verification.
