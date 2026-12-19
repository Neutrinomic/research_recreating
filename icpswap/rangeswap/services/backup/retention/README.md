# J21 bulk retirement of redundant private copies

[SwapDataBackup.mo](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapDataBackup.mo#L202-L206) lets a factory or controller empty the backup map. [J21](../../../../SPEC.md#9-operate-the-service) requires preservation of recovery evidence and pending obligations. The local [bulk operator](bulk.mjs) implements `clearAllBackupData` as one reviewed change to the default listing. It hides **every eligible redundant copy in the configured group** while preserving every encrypted object, the newest active copy for each source and all held revisions.

For example, one pool has an initial copy, a protected copy of an unresolved debit and a later verified copy after reconciliation. Another has an initial and a verified current copy. During the unresolved debit the entire operation is refused. After reconciliation, independent recovery drills and approval, two redundant entries leave the default listing. The five originals remain available through `inspect` and `list({includeRetired: true})` on the [existing manifest](../operator/README.md).

## Evidence required for each pool

A [continuity copy](../README.md) contains authenticated Rechain history. It cannot restore a live Store, Takt engines, Reactor queues or external ledgers. This workflow requires both a verified extension of that history and independent proof of a tested management snapshot for the original pool.

1. Work with a controller authorized for every source in one fixed group of 1–64 pools. Coordinate an exclusive maintenance window. Use the existing maintenance procedures to fence business writes and dispatch. The operator itself never changes pool mode or controls dispatch.
2. Resolve and independently reconcile outstanding transfers. Check the original pool and ledger IDs. Leave held revisions protected. The service refuses pending operations, unsettled transfer aggregates, an open request, unconfirmed activity, active Takt or Reactor work, retired pools or any allocated staging or foreign-return slots. The last condition is conservative, even for historically completed slots.
3. Enroll the newest complete copy for each original source using the trusted capture receipt. Keep the receipt outside the vault. Verify the expected image, controller set and network key. The operator checks the receipt and sealed pages, current certified tip, record count, module and version. It verifies all protected copies and every selected extension to the latest copy from the same source.
4. Independently test restoration and record the management snapshot identity, size and creation time, pre-drill and restored inventory digests, post-drill version, controller set and test time. Preserve that snapshot. The operator checks the current snapshot list and repeats the live inventory comparison. Never load a snapshot on a live canister to use this example. The included rehearsal restores only its own disposable PocketIC pools.
5. Keep an authorized host responsible for reconciling all liabilities, balances, ledger histories, owner claims, recovery routes and other external dependencies. Fail the host's evidence lookup if coverage is incomplete, a dependency changes or an unresolved task still exists. Do not equate empty pending counters with proof of solvency.

## Trusted operator contract

Instantiate `bulk({pools, vault, head, authorize, clock, maxAgeMs, allowLocalRetirement})`. Retirement is disabled by default. The operator exposes only `preview`, `clearAllBackupData` and `audit`.

- Each pool uses its continuity configuration plus `peer` and `recovery()`. The peer supplies the pinned source Principal, raw generated Wire queries, live management `status()`, `snapshots()` and a trusted `inventory()` digest. Status includes the original pool text, running state, module digest, sorted controllers and decimal canister version. Keep peer methods read-only. The test only uses the management update transport for status and snapshot listing during this phase.
- `recovery()` returns the independently pinned `pool`, `network` root-key SHA256, `wasm` SHA256, `receipt`, `snapshot` with hex ID and decimal `taken` and `size`, `controllers`, decimal `version`, `inventory`, `restored` and `testedAt`. The two inventory digests must match. A real host must authenticate that drill record. A supplied hash alone cannot attest to a restore.
- `authorize(action, sources)` authenticates a Principal for all configured pools on every call. Read access uses `read`. A bulk review also requires `retire`. All pools must include the reviewer in their verified management controllers. The host supplies a synchronous trusted `clock()` and a positive `maxAgeMs` for the review, recovery drill and capture. The fixture's 120-second window is a test parameter.
- `head.read()` synchronously returns an independently protected `{manifest, audit, epoch}` record. `manifest` is the current encrypted manifest digest, `audit` is the latest bulk receipt digest or initially null, and `epoch` is a positive policy revision. Use the same head for the existing manifest's reads and enrollment. Ordinary enrollment must preserve the audit digest. Advance the policy revision when authority, scope or a recovery lease changes.
- `head.publish(expected, next, approvedToken)` must synchronously check the exact independently approved token, active authorization, unchanged evidence lease and expected pair, then atomically publish both digests. Return true only upon durable success. Keep rollback protection separate from the encrypted vault. [The test host](fixture-head.mjs) simulates approval and reopens a local file chain. A trusted host must enforce the lease at publication because separate remote reads cannot be atomic with a local commit.

## Review and interruptions

Call `preview(reason)` with a trimmed 1–512 byte reason. Inspect the actor, epoch, starting head, source proofs, exact selected entries and retained entries. An empty set, more than 1,000 selected copies, missing source, stale certificate, unavailable page, expired drill or protected-only set blocks the operation. Never edit the preview to change the selection.

A trusted reviewer independently approves the card's `token`. Call `clearAllBackupData(card, confirmation)` with separate confirmation text `RETIRE REDUNDANT <token>`. The service revalidates the original review. Each ordinary manifest retirement is staged against a private head using the existing retention API. It verifies the complete proposed listing, stores a chained encrypted receipt and rereads all live evidence before the single atomic publication.

- Before publication, every reader still sees the previous listing. Failed attempts can leave unreachable encrypted objects. Keep them intact. Verify the trusted head and recovery state before any new review.
- After an uncertain reply, reopen the trusted head and call `audit()`. Check the token and the published manifest digest. A committed card cannot apply twice. The audit method reads the immutable receipt chain and rechecks authorization. A missing or changed receipt blocks further bulk commits.
- Keep the vault, decryption keys and trusted head recoverable independently. Existing authorized inspectors can continue to verify retired copies through the original enrollment API. No operator method deletes backup objects, loads snapshots, initiates upgrades or releases unsettled funds.

## Local checks and limits

Review [the proof plan](proof/verification.toml), [pinned dependencies](proof/dependencies.sha256), [scenario](rehearse.mjs) and [host tests](head.test.mjs) before executing. The test uses the local-fixtures expanded9 pool and the existing ledger Wasm. Have the locked dependencies of backup, upgrades and the pool test client installed with lifecycle scripts disabled. Use CDK RSX 0.1.5, Node 24, PocketIC 16.1.0, Java and TLA+ 1.7.4. Set `TLC_JAR`, `POCKET_IC_BIN` and the local PocketIC library path. Run here with fresh output paths.

```sh
set -eu
mkdir -p target/tmp
export TMPDIR="$PWD/target/tmp"
run=$(mktemp -d "$PWD/target/repeat.XXXXXXXX")
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$run/design"
sha256sum --check proof/dependencies.sha256
cdk-rsx verify ../../../target/expanded9/rangeswap.manifest.json
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$run/checked"
```

[The first design check](target/design1/report.json) covered 515 distinct states, seven witnesses and seven deliberately faulty controls. [Bulk.tla](proof/Bulk.tla) abstracts two sources, one redundant copy each, one interruption and symbolic evidence. [The full run](target/checked/report.json) repeats the model, pins, four publication tests and a [disposable PocketIC exercise](target/checked/installed.json). Both original pool snapshots were loaded and inventories compared with four independent fixture ledgers. One lost ICRC-2 funding reply prevented a clear before receipt reconciliation. Tests include missing recovery evidence, unavailable history, wrong source, expired review, authority change, interruption between staged writes, disappearance of a recovery pin and loss of the successful publication reply. Only the fixture removes its newly allocated temporary directory. It retains a small evidence summary of counts and commitments.

These results apply to the seeded disposable image, a known single fixture owner and bounded ledger histories. Actual key custody, controller policy, complete external liability enumeration, anti-rollback storage, maintenance exclusivity and recovery drills require a deployment-specific host. The full model-to-implementation correspondence remains unresolved. No production service or deployed canister changed.
