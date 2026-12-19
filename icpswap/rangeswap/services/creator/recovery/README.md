# Reopen a creation wallet after a lost reply

The creator can close the wallet, reconnect, find a pending funding or withdrawal receipt and **verify the original payment without sending it again**. The [journal](journal.mjs) records the exact plan before a registry command leaves the wallet. The [recovery client](recovery.mjs) locates the ledger block, asks for owner approval and supplies that single index to the registry.

The [local results](evidence.json) cover registry V5, pool C14 and the two cached [DFINITY ICRC ledgers](../../../test/official/README.md) in disposable PocketIC installations. Here the creation fee itself goes through the published ledger code.

## What the creator sees

| Original action | Pending | Confirmed in the local test |
| --- | --- | --- |
| Sweep from the registry staging account | 14 atoms have left staging. No creation credit is available yet. | A 2-atom fee leaves 12 available. |
| Fund by allowance | The wallet has paid 15. The registry still shows zero credit. | A 3-atom fee leaves 12 available. |
| Withdraw creation credit | The full 12 are reserved. The ledger may already have paid. | The owner received 10 after a fee of 2. |
| Return an unused passcode | Issuance is disabled and the price has risen from 12 to 17. The return reply was lost. | The original receipt shows 12 restored once. Withdrawing them needs a separate approval. |
| Launch after the return | The returned passcode cannot be reused. | A fresh payment of 17 and a new right activate one empty pool. Its creator can seed liquidity. |

External staging transfers and ICRC-2 approvals have separate ledger fees. In each payment test the first archive creation delayed a committed ledger reply past the registry’s timeout. Five later fixture approvals moved block 5 into an archive. Discovery from checkpoint 4 through tip 10 made one tip request, two ledger page requests and two archive page requests. Reopening checked a fresh tip without downloading any of those pages again. This counts anonymous reads in the test. It excludes registry calls and the registry’s independent verification.

In the [two-creator run](target/batch-8grf94zb/checks/shared.log), both owners used request 1, the same staging amount and the same ledger. The registry issued tickets 1 and 2. Offering the other owner’s block 3 left ticket 2 pending. Block 5 settled it. With 29 in the vault, 17 earned and 12 owed to the other owner, the registry refused a treasury debit of 18. It transferred 17 gross, of which governance received 15. The other creator withdrew all 12 and received 10. The vault ended at zero.

## Integrate the Node clients

Keep the [pricing client’s original options](../pricing/README.md) including the generated registry Wire, manager ledger, approved pool image, pair, decimal scales and authenticated session. Use one private journal per network, owner, registry and manager. An absolute path in a private directory owned by the process user is required. Create the journal explicitly on first use. Reopen it with `create: false`. A missing database on reconnect requires investigation.

```js
import {creatorClient} from '../pricing/client.mjs';
import {icrc3Reader} from '../../receipts/certified.mjs';
import {creatorJournal} from './journal.mjs';
import {creatorRecovery} from './recovery.mjs';

const {owner, registry, manager} = options;
const journal = creatorJournal({
  file: journalPath, owner, registry, manager, rootKey, create: firstUse,
});
const wallet = creatorClient({...options, journal});
const recovery = creatorRecovery({
  ...options, journal, id, rootKey, file: checkpointPath,
  reader: icrc3Reader(anonymousAgent),
});
```

1. **Before a new request**, optionally call `await recovery.start()` with the next unused `bigint` request number. This anchors an empty scan at the certified tip. Use a separate checkpoint file per request. Then review and approve the funding or withdrawal through the pricing client. The wallet application handles any external transfer or grant separately.
2. **On reconnect**, list the original plans with `journal.page({after:0n,limit:16})`. Follow `next` with the next `after` until it is null. Call `journal.intent(id)` and `await wallet.resume(id)` with the original pair and registry. A saved plan alone cannot prove submission. A missing receipt with a saved intent stays unknown. Never infer a refund or resend from it.
3. **For a pending manager payment**, call `await recovery.review()`. Without a checkpoint the client verifies to genesis, including when recovering a prior session without a saved plan. A saved plan must agree with the registry. A missing archive page, changed scope, rollback or over-budget scan raises an error. No match or multiple matches leave the obligation unresolved.
4. **For a unique candidate**, show the owner, registry, manager, direction, gross, fee, expected net, destination, ticket, request number, block and exact method. Use the registry’s ICRC-21 display for `plan.method` and the bytes in `plan.argumentHex`. The [installed adapter](fixture.mjs) demonstrates checking the fields. Pass the original frozen plan to `await recovery.confirm(plan, ownerAgent, showAndApprove)`. Only a literal `true` from the callback permits one `reconcile_at` update. Declining consumes the review and returns `null`.
5. **Read back the result.** A lost reply can still yield `accepted: true` if the original registry reports completion at the expected block. A positive reply without that record cannot confirm payment. Recheck a pending or uncertain result on the original registry. Number zero is a valid block. Invalidate both clients and close the journal on disconnect. Never reuse live prompts across accounts.

The journal uses SQLite transactions with exclusive creation, a unique request number, a writer-specific discard permit and exact integer encoding. An older prompt cannot remove a newer identical request. A pre-send cancellation or a recognized empty rejection may remove the inserting prompt’s record. An admitted ledger refusal consumes its request number. Opening a database and listing its plans never dispatches anything.

## Verify the evidence locally

The [design](DESIGN.md) and [RSX model](proof/README.md) exercise 1,078 states, 38 witnesses and 39 deliberate faults. The [accounting proof](accounting/README.md) checks 30 integer obligations, 20 examples and 11 deliberate errors. The [combined 49-check report](target/batch-8grf94zb/checks/report.json) also covers 81 Node tests and [four fresh registry installations](registered.mjs). No checks were skipped. The implementation remains unqualified.

Use the prepared workspace with Node 24, Python 3.11+, Java, cdk-rsx 0.1.5, Z3 4.15.4, the local TLC 1.7.4 jar in `TLC_JAR` and PocketIC 16.1.0 in `POCKET_IC_BIN`. From `rangeswap/services/creator/recovery`, inspect [the runner](run.py) and [its dependencies](dependencies.sha256) before use.

```sh
sha256sum --strict -c --quiet SHA256SUMS
python3 -IB models.py
python3 -IB test_models.py
python3 -IB verify.py target/batch-8grf94zb | cmp - evidence.json
python3 -IB test_verify.py target/batch-8grf94zb
```

Run `python3 -IB run.py` for a fresh local campaign and pass the new batch path to `verify.py`. Paths and report hashes can vary. The two negative suites reject 13 altered design samples and 34 altered payment, installation and accounting samples.

## Limits

The wallet trusts the local filesystem, the supplied root key, the authenticated original registry and the owner’s display and signer. Protect the journal, checkpoint and backups from deletion and rollback. The checksums detect damage. They cannot establish which copy is newest. SQLite stores private request information on disk. No browser storage or deployed wallet was exercised.

The [scanner](../../receipts/certified.mjs) defaults to 100 blocks per page and 100,000 new blocks per call. Checkpoint writes use an exclusive `.pending` file. Confirm an interrupted writer has stopped before clearing an abandoned lock. A missing payment record cannot prove non-payment. Pool activation, [supplemental exits](../exit12/README.md), treasury transfers and ordinary pool trading have separate receipt rules. All ledger installations were local. No production trust root or real funds were used.
