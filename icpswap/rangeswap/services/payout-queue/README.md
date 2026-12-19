# Find the payouts still reserved for a wallet

The [wallet helper](client.mjs) answers the caller's question from ICPSwap's [getUserWithdrawQueue](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapPool.mo#L588-L605). It returns the gross still reserved on each ledger, the individual transfer legs, the account that should receive them, and who can act next. **Only `assets[i].available` can be spent.** A lost reply can leave funds reserved even when the recipient already has the transfer.

## Read the queue

Use an authenticated, query-only adapter for the original C14 pool. Bind the caller, registry, ordered pair and creation from the selected wallet session, including for a retired pool. Use a new reader after a wallet, market or network change. All quantities are integer atoms.

```js
import {withdrawalQueue, QueueLimit} from './client.mjs';
import {ActivityChanged} from '../owner-activity/client.mjs';

const queue = withdrawalQueue({owner, pool, registry, creation, ledgers, wire, query});
const controller = new AbortController();
try {
  const view = await queue.read({maxPages: 64, signal: controller.signal});
  showBalances(view.assets, view.pendingFunding);
  showOutstanding(view.items);
} catch (error) {
  clearOutstanding();
  if (error instanceof ActivityChanged) showRefreshPrompt();
  else if (error instanceof QueueLimit) offerLongerReview(error.pages);
  else if (error.name !== 'AbortError') showReadError(error);
}
// On sign-out or a change of network or pool
queue.invalidate();
```

`query(method, ...args)` must send the original caller's query to that pool and return the decoded Wire reply. The helper uses only `owner_activity` with `pending_only` enabled. A single call examines up to 32 operations. It follows every remaining cursor, including empty pages and the tail after the two sums already match. Each new read starts at the head. The default 64-page budget limits a single review to 2,048 operations. It is a client choice, independent of pool capacity. An explicit budget can cover the full C14 row limit. Budget exhaustion, a stale page, a mismatched account, cancellation and an interrupted read discard the incomplete result. A canceled query already in progress may still finish.

| Field | Wallet meaning |
|---|---|
| `token0TotalAmount`, `token1TotalAmount` | Outstanding gross, including authorized fees. Each sum must equal that asset's reserved balance. |
| `assets[i].available` | Credit that is separate from pending payouts. Includes returned balances and dust. |
| `agreedFees`, `netIfPaid` | Authorized fees and conditional net. Neither is evidence of a confirmed debit. |
| `pendingFunding` | Number of open incoming requests. These do not increase either payout total. |
| `items[].txIndex`, `leg` | Physical admission and outgoing leg. One trade or LP exit can contribute two items. |
| `request`, `lane` | Ordinary or renewal request. Identical numbers can coexist on all three lanes. |
| `from`, `to`, `token`, `caller` | The pool's default account, exact intended wallet including subaccount, ledger principal and original caller. |
| `state`, `nextActor`, `guidance` | Next action for review. The helper cannot submit, resume, return or reconcile anything. |

An unknown payment requires an [exact receipt](../receipts/finder/README.md) before reconciliation. Conflicting evidence needs investigation. A fee hold can offer review of the original fee or a return of reserved credit. During a pause the helper suppresses the payment actions. Never infer that a transfer failed from elapsed time or absence on this list. Read [full activity](../owner-activity/README.md) for completed operations.

The list uses newest admission first. It includes in-flight, unresolved and held outgoing transfers. Original queue order and delivery time are unavailable. The original memo is absent from this query and `memo` is always `null`. This is a local headless client projection with no change to the pool interface. Historical parity ratings remain separate. The signed wallet and its query transport are trusted. A completed result is a snapshot and cannot authorize a financial operation.

## What passed locally

The [RSX application report](target/batch-czcl9eol/checks/report.json) records 21 checks with no skips. It covers [77 bounded states](proof/README.md), ten witnesses and 14 deliberately weakened controls. The 40 native tests include 32 for this wallet and eight for its activity reader. The [four installed runs](evidence.json) used the V6 registry, fresh unseeded C14 pools and local ICRC fixtures in PocketIC.

* The [mixed run](mixed.mjs) examined 13 checkpoints in 22 wallet pages. It kept the 500-atom fee hold separate from the 1,000-atom unknown withdrawal to a subaccount. A second wallet saw neither. Revoking a position approval between pages invalidated the reading even though both gross amounts were unchanged. The final pool was retired and the LP position closed.
* The [threshold runs](threshold.py) checked eight stages each. With a 3-atom input fee, residuals of 2 and 3 stayed available. A residual of 4 reserved all 4 atoms alongside 2,995 atoms of output. Once the refund paid, the output remained reserved until the correct block was verified. An unrelated deposit and withdrawal left that reservation untouched.
* The [negative checks](test_verify.py) rejected 25 altered report copies. Synthetic native tests cover simultaneous renewal lanes and two-sided LP payouts. The [registered upgrade exercise](../upgrade14/renewed/README.md) separately covers overlapping request numbers on an installed pool.

## Repeat in the prepared local workspace

Inspect the [application plan](target/batch-czcl9eol/verification.toml), scenarios and scripts first. The replay uses the previously pinned SDK, artifacts, packages and local tools. Run from this directory.

```sh
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
bash recheck.sh
python3 -IB run.py
```

The shell script rechecks the saved evidence. The Python runner executes the model and local installations in a fresh directory. Pass its printed output folder to `python3 -IB verify.py` and `python3 -IB test_verify.py`. RSX leaves universal implementation correspondence unresolved. See [release limits](../../IMPLEMENTATION.md#release-blockers).
