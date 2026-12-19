# Find a payment after a lost reply

An owner can recover a staged token return or renewed withdrawal **without knowing its ledger block number**. The [wallet](finder.mjs) searches certified ICRC-3 history, including archive pages. An owner-approved update asks the original pool to check one candidate against its saved transfer. The wallet has no method to transfer tokens, renew a withdrawal, release a reservation or change an allowance.

| Select the original request | When the result is unknown | What confirms payment |
| --- | --- | --- |
| Paired staging return | Approve `reconcile_staged_return_at` | `staged_return_status` reports paid at the reviewed block |
| Trusted foreign staging return | Approve `reconcile_mistransfer_at` | `mistransfer_status` reports paid at the reviewed block |
| Renewed withdrawal | Approve `verify_renewal_receipt`, then review and approve `reconcile_renewal_at` | `renewal_status` for the selected ledger and request reports paid at the reviewed block |

For ordinary deposit, swap, refund, withdrawal and liquidity legs, use [ordinary receipt recovery](../README.md). To find a renewal, open [owner activity](../../owner-activity/README.md). The same request number can refer to an ordinary deposit and a separate renewal on each token. A staged return is recorded separately and only the latest request for that ledger is visible.

## Review with the owner

Use a private checkpoint file per request on a trusted host. Supply an authenticated query function for the original pool and a separate anonymous ledger reader. Pin the network root independently. A new market with the same pair does not own the original receipt.

```js
import {icrc3Reader} from '../certified.mjs';
import {receiptFinder} from './finder.mjs';

const wallet = receiptFinder({
  pool, owner, registry, creation, ledger0, ledger1,
  ledger, kind: 'renewal', id: 1n, file,
  reader: icrc3Reader(anonymousAgent), rootKey, wire, query,
});

// Only before submitting a brand new withdrawal or return, if desired.
// await wallet.start();

// Perform this step each time the owner selects Review.
const plan = await wallet.review();
showStatus(plan);
if (plan.method) {
  const result = await wallet.confirm(plan, ownerAgent, showAndApprove);
  if (result !== null) showStatus(result);
}
```

Pass SDK principals and unsigned `bigint` creation and request numbers. Use `kind` of `paired`, `foreign` or `renewal`. The query adapter takes `(method, ...args)` and uses the matching generated [C14 wire](../../../target/candidate14/rangeswap.wire.ts). The owner agent exposes `rootKey`, `getPrincipal()` and `update(pool, {methodName, arg})`. Invalidate the wallet with `wallet.invalidate()` before changing accounts, networks or pools.

Show the original canister and creation, ledger, owner’s default receiving account, gross, fee, expected net, request, type, block, exact method and arguments. Only a literal `true` from the approval callback authorizes that one review. A declined review returns `null` and cannot be reused. The wallet rereads the owner, policy, trust list where applicable and certified history after approval. Reopening the wallet never submits an old approval.

- A unique match can include block zero. Multiple candidates leave the request unresolved. A missing page, bad certificate, over-budget scan or stale checkpoint raises an error. Preserve the existing file. Never infer non-payment from missing evidence.
- A successful verification still leaves the withdrawal reserved. Review again for a separate reconciliation. After a restart a renewal may need another verification.
- `reply` is the decoded pool response, or `null` for an uncertain response. `accepted` on verification indicates that the same unresolved row was verified. On reconciliation it requires a matching paid row. A Takt execution can remain `sent` briefly after the pool accepts evidence. Check again without resending the transfer. An inconsistent final block requires investigation.
- If an owner enrolled before submitting, a refreshed scan checks every block since the last verified tip. Without that file the first scan checks to genesis. The default budget is 100,000 blocks per scan, in pages of 100. Configure `maxBlocks` and `pageSize` for the ledger. The [reader](../certified.mjs) accepts a single archive hop with one range per callback.

## Local results

All three payments committed on cached DFINITY ledger code in local PocketIC. Each bounded call timed out during archive creation. The owners reconnected after block 5 had moved to an archive. The ledger lengths and balances stayed fixed during recovery.

| Run | Before reconciliation | After reconciliation |
| --- | --- | --- |
| [Paired and foreign returns](registered.mjs) | Each ledger paid 97 of 100 atoms to the same owner. Both requests were numbered 1. | Each pool record became paid once. The foreign reconciliation reply was deliberately dropped after commit. A separate 198-atom reservation remained intact. |
| [Renewal](renewal.mjs) | 32,768 ordinary admissions and eight fee refusals preceded transaction 32,777. The owner saw 4,000 reserved despite receiving the payment. | One transfer delivered 3,997 after a fee of 3. The owner’s original deposit 1 remained unchanged. The reservation cleared once. |

The five history-producing approvals in each test cost another 15 atoms and ended with zero allowance. These approvals are fixture setup. They are never requested by the finder.

The [design](DESIGN.md) and [bounded model](proof/README.md) cover 986 states, 33 witnesses and 32 detected faults. The [local results](evidence.json) bind 27 Node tests, the model and both fresh installations to a [39-check plan](target/batch-crmkczfs/verification.toml). The [RSX report](target/batch-crmkczfs/checks/report.json) leaves application correspondence unresolved.

### Repeat in the prepared local workspace

From `rangeswap/services/receipts/finder` use Node 24, Python 3.11+, Java, cdk-rsx 0.1.5, the retained build and package inputs, `TLC_JAR` pointing to the local TLC 1.7.4 jar and `POCKET_IC_BIN` pointing to PocketIC 16.1.0. The runner stages a separate copy and records a new output directory. Review the [runner](run.py), [dependency list](dependencies.sha256) and scenarios before execution.

```sh
sha256sum --strict -c --quiet SHA256SUMS
python3 -IB models.py
python3 -IB verify.py target/batch-crmkczfs | cmp - evidence.json
python3 -IB controls.py target/batch-crmkczfs
python3 -IB run.py
```

Verify a fresh directory with `python3 -IB verify.py target/batch-…` using the path printed by the runner. Absolute paths and report digests change with a new run.

The [checkpoint](checkpoint.mjs) requires an owner-only directory and private regular files. Keep the whole directory trusted and protected against deletion, rollback and replacement. It uses exclusive creation, file sync, atomic rename and directory sync. If a process stops during a write, verify that it has exited before removing its abandoned `.pending` lock. A saved candidate is never proof by itself. The pool must confirm the complete original transfer. This Node client has no deployed signing UI. These tests establish local behavior for two specific ledger releases. They cannot establish production availability, eventual resolution when evidence is unavailable, or safe custody of real funds.
