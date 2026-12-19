# J21 operator history and failure retention

The [upstream factory](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapFactory.mo#L465-L475) lets an admin empty the history map and failed list. The [queries](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapFactory.mo#L275-L285) expose separate views. [Retry](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapFactory.mo#L407-L433) consumes the failure queue, and [new batches reset history](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapFactory.mo#L526-L534). This local operator service preserves that separation while requiring an explicit selection. It keeps every task, failure and retry in the [coordinator journal](../coordinator.mjs). Admitting a batch never hides earlier records.

## Review and clear

An authenticated host creates `retention(directory, authority)` from [retention.mjs](retention.mjs) using the existing directory holding `batches.json`. All reads and writes take the coordinator's exclusive `writer.lock`. If busy, wait for the operator running the batch. Do not remove a stale lock until an operator verifies the previous process has stopped and reconciles any interrupted writes.

1. Supply a synchronous trusted `authority()` callback with canonical governance, factory and actor principal texts, the current `admins` list, `active`, a positive policy `epoch` and the externally approved review digest in `approved`. Keep that policy stable during the synchronous commit and advance the epoch whenever it changes. The authenticated actor must be governance or an admin. The journal must agree on governance and factory. Never take the callback or the approval digest from a request body.
2. Select exact keys from the relevant view. `getPoolUpgradeTaskHisList()` returns one row per task. `getPoolUpgradeTaskHis(poolPrincipalText)` filters it by pool. `getUpgradeFailedPoolList()` returns one row per failed event with its original attempt, stage and error. The rows are flat and include a `clearable` flag. They are local JavaScript records, with no public Candid endpoint.
3. Call `review(method, keys, reason)` for 1–1,000 distinct visible rows with a trimmed reason of 1–512 UTF-8 bytes. Duplicates, stale keys, unknown items and any ineligible item reject the entire selection. The original methods now take the reviewed card. There is no implicit clear-all.
4. Inspect the selected rows, the original task and event records, both release digests, controller pair and recovery outcome. Obtain independent approval for the card's exact `id` through the trusted host. The digest covers the journal revision, preceding receipt, reviewer, policy, reason and exact item hashes. The local fixture simulates this approval. A hash on its own does not authenticate a reviewer.
5. Call the matching method with the unchanged card. The service reloads the records under the lock, rechecks authority and approval, and publishes one receipt. A changed journal, earlier clear, changed authority or different operation requires a new review. An exact replay in the same authorized scope returns the original receipt.
6. Reopen the projection and inspect `audit()`. Preserve the original journal, receipts and a separately trusted copy of the receipt head. A new task on a previously cleared pool remains visible.

| Operation | Exact selected keys | Required evidence |
| --- | --- | --- |
| `clearPoolUpgradeTaskHis(card)` | `batch/pool` | `Done` with verified restore and cleanup, or a verified `Skipped` at an equal or newer release |
| `clearUpgradeFailedPoolList(card)` | `batch/pool#eventNumber` | An earlier failed attempt on a task that reached one of those terminal states on a later attempt |

A clear hides rows only from its selected view. The unfinished task and every unresolved failure stay visible, including uncertain installation, verification and restore outcomes. The coordinator retains the target lock. The service has no install, retry, snapshot removal or pool administration adapter. Reconcile unresolved outcomes with the [batch runbook](../README.md) independently. A failed operation that never reaches a verified terminal state remains ineligible.

## Storage and trust

Each approved card is published once under `<journal-directory>/retention/000000000001.json` and succeeding numbers using a synced temporary file, an exclusive hard link and a synced directory. A crash may leave an ignored UUID temporary file. After recovering the lock, inspect the receipt sequence before retrying the same card. Missing interior receipts, altered records, broken links, changed terminal tasks and an unsupported progression fail closed. Archive the entire journal directory together.

The process requires a trusted local POSIX filesystem and the reviewed version of the journal writer. Receipt files are append-only through the API. A privileged filesystem writer could truncate the tail or rewrite the archive. Anchor the receipt head and preserve backups separately. The host is responsible for binding identity, policy, epoch and external approval. This rehearsal has no durable governance integration, registry transition or live deployment. A different controller pair requires separate reconciliation. Reads replay the entire local journal and receipt chain. No production capacity has been established.

## Verify locally

Use Node 24, the reviewed lockfile and dependencies from [the parent service](../package-lock.json), the pinned TLC JAR in `TLC_JAR`, and the local PocketIC executable in `POCKET_IC_BIN`. Inspect the commands, scenario and dependencies before running. The [reviewed input hashes](inputs.json) cover the coordinator, test helpers, IDL and ledger image. The scenario rejects changed inputs. For a fresh checkout, rebuild or recover the reviewed fixture images and ledger first. Preserve existing reports and choose fresh output names.

```sh
cdk-rsx proof doctor
cdk-rsx proof check --design-only --out-dir target/design-check
cdk-rsx proof check --offline --out-dir target/full-check
cdk-rsx upgrade rehearse --baseline ../target/limits-image2/rangeswap.manifest.json \
  --candidate ../target/limits-image3/rangeswap.manifest.json \
  --scenario rehearse.mjs --output target/recheck-limits.json
cdk-rsx upgrade rehearse --baseline ../../../target/expanded5/rangeswap.manifest.json \
  --candidate ../../../target/expanded6/rangeswap.manifest.json \
  --scenario rehearse.mjs --output target/recheck-legacy.json
node audit.mjs target/recheck-limits.json target/recheck-legacy.json
```

The design run preceded the implementation. [Views.tla](proof/Views.tla) explored 86 distinct states with six witnesses and five deliberately faulty controls. The model covers one task, one failure and retry, two independent views, revocation and one concurrent revision. The full proof run passed 11 journal tests. Universal correspondence between the model and JavaScript remains unresolved.

Both three-pool [PocketIC rehearsals](rehearse.mjs) used populated pools, real generated Wire calls and the actual coordinator. One primary already ran the successor. A second pool received KEEP, lost the reply and completed by observing the installed module on retry. The third pool simulated uncertain delivery without installing. It remained stopped with the old module, a retained snapshot and an unresolved lock. Clearing the completed and skipped tasks and the one settled error preserved the original journal bytes, installation count, management versions, snapshots, ledger histories, balances and restored operation receipt. A new batch overlapping the held pool was rejected. The limits pair reads the mode budget. The legacy pair alone uses a pinned fresh-fixture mode count.

[The offline audit](audit.mjs) checks the report, local trial journal, receipt head, implementation digest, input commitment, selected rows and residual lock evidence. The two verified reports and their journals live under the ignored `target/` directory. [SHA256SUMS](SHA256SUMS) records the source and local evidence fingerprints. The results apply to the two tested image pairs and the local operator service.
