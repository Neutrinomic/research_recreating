# Recover a creator’s final withdrawal

When the [creation wallet](../recovery/README.md) runs out of ordinary attempts, check the last withdrawal on the original registry. **If a transfer is pending, verify it without sending another payment.** After a definitive full refusal, the creator may be eligible for a separately numbered withdrawal. The [wallet](recovery.mjs) can reopen a saved attempt and find the ledger receipt, including in an archive.

This is a Node client for registry V5. It uses the [existing exit methods](../exit12/README.md). No registry upgrade or new permission is required.

## What to show the creator

| Observation | Action |
| --- | --- |
| Available credit or a newly returned passcode | Check ordinary withdrawal eligibility first. Returning a passcode credits the creation wallet. External delivery needs a separate signature. |
| Ordinary attempts exhausted, no open rights or payments, latest full withdrawal refused | Show the current credit, fee, net, default account and earliest retry. Wait 60 seconds from the last ordinary request before the first protected attempt. |
| Protected refusal | Up to 16 protected attempts are available per owner. Wait 15 minutes after each refusal while protected attempts remain. |
| Shared capacity | Wait 24 hours after the prior refusal. The registry shares 5,600 further slots across owners. Other owners may consume the remaining slots. Warn that this may be the last attempt. |
| Saved request, no receipt | Show `unknown` and the saved sequence. Check that receipt again. A missing reply or expired deadline cannot prove non-payment. |
| Pending receipt | The full gross remains reserved. Look for its transfer. Zero or several candidates leave the payment unresolved. |
| One candidate | Display the original terms and proposed ledger block. Ask for explicit approval of `reconcile_exit`. The registry verifies the complete memo and prevents block reuse. |
| Paid | Show the block, gross debit, fee and net. Block zero is valid. |
| Refused | Check the restored full credit, remaining quota and new retry time. A new withdrawal needs a new review. |
| Uncertain or unreadable | Keep the original journal. Reconnect to the same registry and inspect the same sequence. Never automatically replace the payment. |

The registry assigns a global admission number to each supplemental withdrawal. The owner's receipt omits that number. The [selector](select.mjs) checks the source, destination, amount, fee, dispatch time and memo. It requires the `rsxext01` prefix, a possible registry number and the exact owner sequence. Even a single matching block is only a candidate. The original registry verifies the private number before accepting payment evidence.

## Wallet integration

Keep the [ordinary journal](../recovery/journal.mjs) separate. Open one private SQLite [exit journal](journal.mjs) per network, owner, registry and manager. Use an absolute path in a private directory. Set `create: true` only on first use, then use `false` for every reconnect. If the file is lost, investigate the missing record before starting a new session.

```js
import {icrc3Reader} from '../../receipts/certified.mjs';
import {exitJournal} from './journal.mjs';
import {exitRecovery} from './recovery.mjs';

const scope = {owner, registry, manager, registryWire, rootKey};
const journal = exitJournal({...scope, file: journalPath, create: firstUse});
const wallet = exitRecovery({
  ...scope, journal, connected, now, registryCall, ledger, sequence,
  file: checkpointPath, reader: icrc3Reader(anonymousAgent),
});
```

Pass the authenticated principals and trusted IC clock from the [exit client](../exit12/README.md). Pin the registry Wire module and network root independently. `registryCall(registry, owner)` supplies the original owner's private queries. `ledger(manager, owner)` reads the live manager fee. Use a JavaScript number for `sequence` in 1 through 5,616, BigInts for amounts, blocks and times, and a private checkpoint file per sequence.

1. Call `await wallet.inspect()`. Choose the pending sequence or an available next sequence from the original registry. Recreate the wallet with the corresponding checkpoint if the sequence changes. Use `journal.intent(sequence)` to read a saved plan.
2. Before a new withdrawal, optionally call `await wallet.start()` once. It checks the next unused sequence around a certified tip. Without that checkpoint, subsequent discovery verifies back to genesis. An admitted or saved request cannot acquire a new starting tip.
3. For an eligible new payment call `await wallet.reviewWithdrawal(expires)`. Set a deadline at most five minutes ahead in IC nanoseconds. Show the previous refusal, owner, registry, ledger, sequence, policy revision, gross, fee, net, destination, deadline and quota. A fee change requires a new review. If the registry's fee is stale, governance or a controller must call `refresh_manager_fee` first.
4. To check a prior payment call `await wallet.review()`. It never submits a withdrawal. The only possible update from this path is an evidence check. Show `plan.receipt` with the original fee even if the manager has since refreshed it. Only `action === 'reconcile'` offers a block for verification.
5. For either update, compare the wallet display with the registry's ICRC-21 preview using `plan.method` and `Uint8Array.from(plan.arg)`. Call `await wallet.confirm(plan, signer, showAndApprove)` with the original frozen plan. The signer supplies `rootKey`, `getPrincipal()` and `update(canisterId, {methodName, arg})`. Only a literal `true` from the approval callback authorizes the reviewed bytes. Declining consumes the prompt and returns `null`. A payment and a check require two approvals.
6. Read the resulting `status`. For evidence, `accepted` requires a matching paid receipt even if the update replied positively. A lost response can still be resolved by that receipt. Call `wallet.invalidate()` and `journal.close()` on disconnect. The [installed example](registered.mjs) checks both reconnects.

The scanner defaults to 100 blocks per page and 100,000 new blocks per call. Missing archive pages, excessive scan work, a changed identity or damaged evidence stop the review. The previous checkpoint remains available. Investigate an abandoned `.pending` lock before removing it. Avoid restoring stale backups. The local journal detects damaged entries and serializes writers sharing the same file. It cannot detect a rollback to an older valid copy or coordinate independent devices.

## Local evidence

The [design](DESIGN.md) covers the creator's final balance after passcode repricing. In both [fresh installations](evidence.json) the registry returned the original 12 atoms after the price rose to 17. A live fee change on the local ledger caused four ordinary refusals. The first ledger archive delayed a committed withdrawal beyond the registry’s timeout. The wallet lost its reply, reopened the journal and found block 5 in an archive. Only the evidence check closed the reservation.

| Local case | Owner sequence | Registry number | Gross | Fee | Received | Block |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [First protected attempt](target/batch-f9ejzngt/checks/protected.log) | 1 | 1 | 12 | 3 | 9 | 5 |
| [First shared attempt](target/batch-f9ejzngt/checks/shared.log), after 16 protected refusals | 17 | 18 | 12 | 3 | 9 | 5 |
| [Second creator](drift.mjs) in the shared run, after a fee refresh | 2 | 19 | 12 | 4 | 8 | 11 |

In the shared run, the second creator's first refusal took registry number 1. The first creator's ordinary request 1 remained a separate completed deposit. While that creator's payment was pending, the second creator’s old fee approval became stale. The registry refused an unauthorized refresh. Governance read the new fee from the configured ledger. The original owner’s archived transfer still matched at fee 3. After that check, the vault held exactly 12 backing the second creator. A fresh review at fee 4 paid the second creator 8, leaving zero in the vault.

From checkpoint 4 to tip 10, discovery made one anonymous tip request, two ledger page requests and two archive page requests. Reopening at the same tip needed one new tip request and no page reads. Counts exclude registry calls and the registry’s own verification. [Controls](controls.mjs) exercise incomplete pages, changes to receipt terms, saved requests without a receipt, stale or concurrent approvals and an apparent success at the wrong block.

The [RSX checks](target/batch-f9ejzngt/checks/report.json) include the [TLA+ model](proof/ExitRecovery.tla) with IC callback rules, 398 states, 32 witnesses and 40 deliberate faults. The [Z3 checks](proof/Exit.smt2) cover 17 integer obligations, 10 examples and 9 controls. The 36 [Node tests](target/batch-f9ejzngt/checks/native.log) include all 5,616 possible sequence boundaries. No checks were skipped. These finite checks assume authenticated registry reads, trusted local storage and a trusted network root. They leave universal implementation correspondence, progress without a receipt and independent production review open.

## Recheck locally

Use the prepared workspace with Node 24, Python 3.11+, Java, cdk-rsx 0.1.5, Z3 4.15.4, TLC 1.7.4 and PocketIC 16.1.0. Review [the runner](run.py), [the local dependencies](dependencies.sha256) and [the verification script](verify.py). Run from `rangeswap/services/creator/exit-recovery`.

```sh
sha256sum --strict -c --quiet SHA256SUMS
python3 -IB models.py
python3 -IB test_models.py
python3 -IB verify.py target/batch-f9ejzngt | cmp - evidence.json
python3 -IB test_verify.py target/batch-f9ejzngt
```

For fresh runs set `TLC_JAR`, `POCKET_IC_BIN` and the required local library path. Run `python3 -IB run.py` and use the new batch directory in both verification commands. Report paths and hashes can change. The two negative suites reject 15 altered design samples and 37 changes to the execution evidence. The [wider recheck](target/suite-s2TVke0i/test.log) also checked the earlier local evidence for the 22 journeys and original method inventory. No live endpoint or real funds were used.
