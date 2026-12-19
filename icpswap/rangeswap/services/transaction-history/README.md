# Private transaction history for pool operators

[history.mjs](history.mjs) turns the [verified receiver](../transaction-receiver/README.md) journal and latest synchronization result into a private, read-only view. It reads no network endpoint and cannot sign a payment. Use it in an authenticated controller session on the host that owns the journal.

## Open the view

Give the view only the receiver's three local read methods. Keep the receiver's updates in a separate operator action.

```js
import {transactionHistory} from './history.mjs';

const {status, page, lookup} = receiver;
const history = transactionHistory({status, page, lookup});
const local = history.progress();
const batch = history.page({after: 0, limit: 25});
const operation = history.lookup(1);
```

Show the `title` and `next` fields of the progress result. Read the local counts from `local.saved`, `local.confirmed` and `local.awaitingConfirmation`. The latter is the number of saved records still awaiting confirmation **by this receiver**. A confirmed archive receipt says nothing about another controller's backup.

When the operator runs `receiver.sync()`, pass that result to `history.progress(result)`. Use only the most recent result from this exact receiver and stream. Discard it on restart, failure or account change. If the call throws, use `history.progress()` without an observation and keep the original journal. The helper masks local read errors. Handle sync failures in the host without forwarding raw exceptions.

## Understand progress

| Status | Meaning and action |
| --- | --- |
| Local copy only | There is no matching observation. Check the retained history once. |
| Progress may have changed | The saved or confirmed cursor moved. Discard the old result. |
| Reconcile acknowledgement | A saved page lacks local confirmation. Verify the stream and retry `receiver.sync()` to compare and acknowledge the exact page. Never repeat a ledger transfer. |
| Dispatch paused | A page may be saved during a pause. Wait for dispatch to resume. |
| Historical index incomplete | Call `receiver.prepare()` once, then check progress with another sync. |
| Copying retained history | Continue even when the pool has zero pending records. A different receiver may have acknowledged them. |
| Page acknowledged | A successful sync returns the pool counters sampled before acknowledgement. Poll once more to see a fresh sample. |
| Caught up at last read | Every completed record seen then was copied and confirmed. Later settlements may appear. Back off between polls. |
| Review source and journal | Investigate changing identity or inconsistent counters. Preserve this copy and never advance the cursor by hand. |
| History unavailable | Check the active controller, key, file permissions and journal integrity. |
| Check the search | Correct the cursor, filter or transaction number. |

The pool's `source.pending` and `source.acknowledged` are global counts of completed transactions. A pending export is already settled financially. `source.unscanned` counts physical slots awaiting historical indexing. `remainingAtRead` counts completed records beyond the saved cursor. Unsettled transfers, disputed receipts and active fee holds belong in the pool's open obligations and the owner's operation receipt. An absent history row cannot establish that a transfer failed.

## Read the records

- `page({after, limit, actor, owner, position})` scans 1 to 100 local records after a settlement sequence. The default limit is 25. Follow `nextAfter` until it is null, including after an empty filtered page. Use BigInt for a position ID. Principal filters accept canonical text, objects or bytes.
- `actor` identifies the recorded caller or the beneficiary of an automatic exit. `owner` uses the recorded owner at decision, including the minter and the owner before a delegated transfer. The recipient and approved delegate have separate fields. Missing owner observations cannot match an owner filter. `unknownOwners` counts these omissions within the scanned page.
- `lookup(transaction)` takes the one-based physical transaction number. A found result carries `row`. A missing result gives a recovery hint. Distinguish the pool's transaction number from its completion sequence, owner request number, position ID and ledger block. Renewals have a separate numbering space per token.
- Token 0 and token 1 follow the configured ledger order. Use integer ledger units. The swap fee is distinct from a transfer fee. A paid leg includes gross, net, charged fee and block, including block zero. “Kept in pool” records dust or a definitively refused payout. The whole gross was credited at settlement and no transfer fee was charged on that leg. A refused input created no pool credit. A pool-balance swap has no ledger payment legs.
- Market and position fields describe the original decision. Old observations can be absent. Preserve the nulls and display the associated notice. Never infer a historical price or position from the current pool. These records cannot prove a current spendable balance.

## Privacy and verification

The view omits payment memos and subaccounts. Default JSON serialization and Node inspection of its result objects, nested rows and payment legs show a redaction. Anyone with direct access can still read fields, including principals. Keep them out of public APIs, logs, analytics and error reports. The host must enforce access, clear screens and discard observations on controller changes. The view cannot attest remote identities or revoke prior copies.

The [verification plan](proof/verification.toml) pins the original receiver and local images. Use Node 24, RSX CLI 0.1.5, the reviewed shared test and receiver dependencies, `TLC_JAR`, `POCKET_IC_BIN` and any required `POCKET_IC_LIBRARY_PATH`. Inspect the scripts and pinned inputs before running from this directory with cached packages.

```sh
npm ci --offline --include=dev --ignore-scripts --no-audit --no-fund
cdk-rsx proof doctor
cdk-rsx proof check --offline
```

The [local evidence](evidence.json) covers a finite view model, native tests and two PocketIC examples using the unchanged receiver. Each example drives 29 mixed settlements, a pause, a lost acknowledgement and a journal restart. The upgraded example also tests historical indexing and absent original observations. No remote endpoint, production deployment or universal proof of implementation correspondence is claimed.
