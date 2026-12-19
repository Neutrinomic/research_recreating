# J21 operator rehearsal

This is a local batch coordinator for [J21](../../../SPEC.md). It runs inside the pinned RSX CLI's disposable PocketIC instance. It has no production endpoint, wallet, signing or remote deployment command. Never use fixture policy or fixture identities as governance credentials.

The [candidate 8 to candidate 9 compatibility report](FROZEN.md) covers the exact unseeded releases, rollback and a separate aligned-path rebuild. The two frozen images cannot complete KEEP.

## Reproduce

Use the parent project's locked CLI 0.1.5, Node 24, PocketIC, Java and TLA+ 1.7.4. Set `TLC_JAR` and `POCKET_IC_BIN` to absolute paths. On the Nix test host also set `POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib`. Review the [model](proof/Batch.tla), [checks](proof/verification.toml), [coordinator](coordinator.mjs), [PocketIC adapter](pocket.mjs), [scenario](batch.mjs), [custody diagnostic](custody.mjs), [limits probe](limits.mjs), [health smoke test](health.mjs), [ledger setup](../../test/rehearse.mjs), [chunk handling](../../test/chunked.mjs), [audit](audit.mjs), [unit tests](coordinator.test.mjs) and pinned dependency manifests before execution.

Start in `rangeswap/services/upgrades`. Run the model and both deliberately broken controls before rehearsing the implementation.

```sh
set -eu
mkdir -p target
run=$(mktemp -d "$PWD/target/check.XXXXXXXX")
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$run/design"
npm ci --ignore-scripts
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$run/checked"
cd ../..
```

Build the [fixture ledger](../../peers/ledger/README.md) and install the parent test dependencies with lifecycle scripts disabled. Use two reviewed, immutable RSX release directories containing different Wasms. Set `old` and `next` to their manifest paths. The local examples used `target/expanded5/rangeswap.manifest.json` and `target/expanded6/rangeswap.manifest.json`. These development outputs are machine-local. For each release set `manifest` to its manifest path and `release` to a distinct file name. Assigning the same image two release numbers makes an uncertain install impossible to resolve by digest. For one image use the separate [same-image rehearsal](../../UPGRADE.md).

```sh
# Verify and archive each release while its own source is in place.
# Run this line once per release, before switching to the next source.
cdk-rsx verify "$manifest" >"$run/$release-verified.json"
```

With both verified release directories available, run the preflight and rehearsal. The standalone verification step also checks the source tree. Re-running it for the old image after changing its source directory will fail.

```sh
cdk-rsx upgrade preflight --baseline "$old" --candidate "$next"
cdk-rsx upgrade rehearse --baseline "$old" --candidate "$next" \
  --scenario services/upgrades/batch.mjs --output "$run/rehearsal.json"
node services/upgrades/audit.mjs "$run/rehearsal.json"
```

The runner first upgrades one populated canister and verifies its retained state using the old Wire client. The coordinator uses that canister to exercise a skip and prepares four additional pools with two ledger canisters each. A separate registry-activated control must be refused before admission. The command should return PASS and the audit should report two completed upgrades, one skip and two deliberately held failures. Any other count, digest, snapshot, Wire or ledger mismatch fails the scenario. Archive the CLI receipt, its referenced journal, the model report, the source files and the manifests together. The journal includes private fixture data.

To exercise mode exhaustion independently, use a fresh, disposable `local-fixtures` source image that exposes `operator_limits`. The control deliberately consumes all 255 mode changes on this isolated pool.

```sh
cdk-rsx test --artifact "$fixture" --scenario services/upgrades/limits.mjs \
  --output "$run/mode-ceiling.json"
```

## Operating procedure

1. **Approve a specific package and membership.** The fixture supplies release numbers 1 and 2, principal bindings and active membership. A proposal must name 1–1,000 distinct known targets and two distinct controllers. The coordinator checks the acting governance principal, factory, exact controller set, release numbers, constructor argument digest, actual Wasm bytes, SHA-256 and the 4 MiB ceiling. Each task records its batch and target, approved plan, observed module hash, management version and controller set. The management version can change with ordinary updates. It is separate from the approved release number. A matching or newer approved version skips installation. Read `pool_terms` for every running target that would change code. Only an unretired standalone pool with anonymous registry and zero creation ID may proceed. The registry has no supported governed digest transition here. Installing a different module on a managed pool would leave its existing pin stale, so the coordinator refuses the task without changing the pool or the pin.
2. **Admit once.** Use `admit(batchId)` then `run()`. Admission rejects another pending queue, duplicate batch IDs and overlapping unresolved targets. Every durable event writes a mode-0600 temporary file, fsyncs it, replaces the journal atomically, then fsyncs its directory. A writer lock excludes concurrent coordinators in that directory. The plan commitment detects accidental changes. The host and the policy callback must be trusted.
3. **Fence the pool.** Refuse a pre-existing SDK hold when the controller's `operator_health` query exists. Older sources require an explicit unpaused fixture assumption in the approved plan. Read controller-only `operator_limits` and require `can_restore_mode` before changing the source. Save the mode counter, verify it again immediately before the fence and require the expected increments throughout restoration. Legacy images without the query may use only the explicit zero or one setup write recorded for each fresh local fixture. No fallback overrides an actual refusal. Record the original business mode and pre-fence inventory, set mode 2, pause SDK dispatch and poll pending callbacks immediately, then at most three more times at 30-second PocketIC intervals. Require zero incoming and outgoing Reactor counters. Where available, also require the controller health view to show zero workflow, logical and physical counts. An undrained logical Takt task on a legacy source can still reject KEEP. Do not waive that check or force delivery.
4. **Freeze and back up.** Read the known LP, receipt, order, ticks, balances, permissions, activity state, replay watermark, both ledger histories, allowances and staged accounts. Repeat the inventory check before stopping. Stop the target, recheck the installed module and controllers, take a management canister snapshot and verify its ID, timestamp and size against the returned list. Unknown existing snapshots block the task. External ledgers remain independent of the snapshot.
5. **Replace only the authorized image.** Re-read the active proposal, target, source hash, stopped status and controllers. Persist the Installing stage before sending one KEEP request with pre-upgrade checks enabled. The adapter uploads verified chunks when needed. A lost reply remains at Installing. A retry can only advance to verification when the distinct approved destination hash is already installed. An unchanged or unexpected hash stays held for investigation.
6. **Verify before restoring service.** Confirm the destination and pinned snapshot, start under mode 2, reapply SDK pause and compare both the old and new Wire projections and ledger readings with the frozen digest. When exposed, cross-check the richer market, tick bitmap, position and owner-filtered limit order views against the retained state. Capture the differing inventory on mismatch and retain the backup. Recheck state and authority before lifting the pause. Persist Unpause before resuming the SDK and Restoring before the single mode mutation. Acknowledged mode restoration requires the original mode, resumed dispatch, the expected mode counter where available, and an exact inventory comparison. Only the two planned Rechain records and corresponding epochs may change when a round trip was needed. Recheck before deleting the pinned backup. A failed cleanup resumes at Cleanup.
7. **Retry one failure while idle.** Use `retry(originalBatchId, originalTaskId)` against the same journal, same PocketIC instance and the current trusted proposal. A new coordinator object reads all prior events from disk. A failure records the stage and reason and allows other targets to continue. Changes to package, operator, target membership or controllers must be resolved first. Reopening an already completed task or using another batch's ID fails.

## Holds and recovery

| Condition | Required response |
| --- | --- |
| Snapshot response or writer ownership uncertain | Stop scheduling. Check the original process has exited and inspect the durable journal and management snapshot list before releasing a stale directory lock. Never overwrite an unknown snapshot. |
| Committed KEEP lost its reply | Check the distinct destination digest, controller set and saved snapshot. Retry verification from the original task. |
| Old digest remains after ambiguous delivery | Keep the pool stopped. Resolve the management request independently. No automatic resend, reinstall, rewind or forced unpause is provided. |
| Wire, receipt or physical ledger drift before resume | Leave the business fence closed and keep the backup. A single additional ICRC-3 direct transfer from the designated test donor to the default pool account with a matching increase is classified separately. No other inventory may change for this classification. Both classified and unexplained changes block progression. |
| Dispatch reply lost | Read the live pause status. Continue only with the business fence intact and the inventory still matching. |
| Mode reply lost or process stopped after opening | Recover from Restoring by observing state, without sending the mode mutation again. If the expected original mode, counter, dispatch or custody is missing, keep the backup and investigate. The pool may already be open. The coordinator does not force another mode change. |
| Custody drift after opening | Stop cleanup and retain the evidence. Reconcile activity on both ledgers before any operator decision. A later legitimate trade also requires review. |
| A backup might need loading | A canister snapshot cannot rewind either ledger. Loading it can duplicate a payment or lose a valid credit. This coordinator never automatically loads a snapshot. |

The journal survives rebuilding the JavaScript coordinator in a live instance. Terminating the rehearsal destroys its isolated PocketIC state and management snapshots. A journal alone cannot recover that environment.

## Evidence and limits

The [design and implementation checks](target/full3/report.json) explored 318 distinct states of a single-task model with one retry. Eight witnesses include revoked authority, changed package, controller loss, ambiguous delivery both before and after commitment, successful retry, held mismatch and success. Removing the final authorization check or opening before verification violated the invariant as expected. This bounded result assumes an atomic final authorization and management admission. It does not prove implementation correspondence or distributed exclusion.

The [second model](proof/Finish.tla) explored 36 states with five witnesses covering both reply-loss windows and custody drift. Its four controls detected an ignored mode ceiling, an ignored registry pin, a repeated mode write and unsafe cleanup after a classified inbound transfer. [The combined checks](target/full-hard1/report.json) also ran twelve local tests. One recovered the exact on-disk journal copied after a mode write but before recording a reply. This simulated loss of coordinator state in a live instance. It did not restart PocketIC. The model assumes an exclusive maintenance window. Real ledger observations and snapshot deletion span separate calls.

The [installed mode-limit check](target/limits-test1.json) exercised [fixture image 5f1723ca](target/limits-verify2.log) from [the isolated source copy](target/limits-src1/Cargo.toml). The first compile found a query scoped to the write-only view. This copy includes the shared fix for `fee_refresh_after`. The control verified controller-only access, refused normal-mode maintenance at 252 changes before any backup, allowed exit-only pause and restore at 253 and refused another transition at 255. A [same-image KEEP](target/limits-health1.json) also retained the position and receipt. This fixture image is separate from the numbered pool candidates.

The [feature transition rehearsal](target/feature-trial1.json) used the same frozen source and absolute build path with `local-fixtures` enabled for the source and disabled for [default image e9d4c0b3](target/limits-verify3.log). The [compiler policies matched](target/feature-preflight1.log). All four changing targets in the [journal](target/run-FyEzVa/batches.json) read live limits with no fallback. Two reopened, one equal version skipped and both deliberate holds retained their backups. The offline audit returned SHA-256 `ecd25f8ac9a14d4efdc455cc63b82d728e70815880f67cbaa1e0a92ebc91d90b`. This checks one feature transition using fixture-created state. It cannot certify a deployed pool or an arbitrary schema change.

The [hardened rehearsal](target/batch15.json) and [journal](target/run-3WaPvt/batches.json) used expanded5 and expanded6. They recovered a lost dispatch reply and a lost mode reply, refused a sixth registry-managed control and recorded two distinct custody holds on the same target. A direct one-atom transfer from the designated donor matched its new ICRC-3 receipt. A further unlogged fixture mint made the drift unexplained. Neither case deleted the backup. The old images lack `operator_limits`, so this run used explicit local setup counts. The journal SHA-256 was `d2e4e678040706d92cddaa11a892ad502b9b76c169acbb987f0ef7534c81d321`.

**Expanded6 to candidate8 is blocked.** [Preflight](target/bridge68-preflight.log) reported a compiler policy mismatch with different recorded build roots. An actual populated KEEP from `c8ffbfe1` to `0fc2f50b` trapped with `root catalog rejected` before any batch sends. The [expected-rejection report](target/rejected15.json) verified the original image, LP marker, both ledger projections and replay behavior after the trap. This observation does not isolate a particular root layout change or prove that rebuilding at the same path will resolve the mismatch.

Earlier receipts below use the [archived scenario](target/original-audit/batch.mjs). The offline audit recognizes its pinned digest and validates its original event schema.

The [controller-aware rehearsal](target/batch11.json) and its [journal](target/run-U9oeox/batches.json) used [source ad41c0a3](../../target/verify-expanded5.log) and [candidate c8ffbfe1](../../target/verify-expanded6.log). The [compiler policies matched](target/bridge56-preflight.log). Every non-skipped target read an actual unpaused controller health status before fencing and recorded all five zero work counts before stop. The newer market, price, tick bitmap, LP and caller-filtered order projections were also checked before opening. The journal SHA-256 was `ae39f271f07967cfc2dc3951e024dc13a629898999543e6a01ef96ba8982258e`.

The [legacy rehearsal](target/batch10.json) and its [journal](target/run-oY0VPv/batches.json) used images beginning `2e7d5914` and `c45871e6`. The two completed tasks preserved exit-only and normal mode respectively. The run exercises a controller change, an unrelated dispatch hold, a revoked package after backup, lost committed reply, changed physical custody and unknown delivery before submission. Management calls, both ledgers and both Wire interfaces are real local executions. Reply loss, polling delays, approval changes and the unavailable legacy health query are controlled fixture injections.

A [negative rehearsal](target/rejected10.json) from `2e7d5914` to `7850321b` passed static compiler-policy preflight and trapped with `root catalog rejected` during KEEP. The old module, ledger projections, position, paused mode and duplicate handling were checked before and after reopening. This pair remains **incompatible**. To reproduce only this known negative control, add `--expect-rejection 'root catalog rejected'` to the rehearsal command with that incompatible candidate and a fresh output path. Never treat a negative-control pass as a release approval.

The standalone controller health tests on [ad41c0a3](target/health5.json) and [c8ffbfe1](target/health6.json) confirmed that the business fence survived same-image KEEP, the SDK automatically resumed, an unrelated caller could not inspect operator health and the coordinator successfully re-paused and checked the Takt and Reactor counters. To exercise that path on a release with this query, use the same manifest twice with `--scenario services/upgrades/health.mjs`. Another [expected rejection](target/rejected9.json) from `0209e53c` to `ad41c0a3` also had a [compiler policy mismatch](target/bridge45-preflight.log). Use the same absolute source build path for successive releases and keep their generated release directories distinct. Review any compiler policy differences before rehearsing a candidate.

Production requires authenticated proposal and registry integration, independently approved package identities, exclusive control across operators and controllers, complete paginated inventories for every owner and market, secure persistent evidence storage, a tested disaster recovery plan and reviewed migrations between the precise deployed and proposed images. Here the factory is a controller canister fixture, membership and approvals are local inputs and the trusted administrator controls the rehearsal. KEEP automatically resumes SDK execution, so the rehearsal assumes drained work and exclusive administration while the business fence remains closed. The inventory covers the finite fixture. It cannot certify arbitrary pool state or external activity. The offline audit checks consistency and is not an authenticity proof.
## Registered market

The [six-canister rehearsal](market-keep.mjs) covers a funded pool on the supported candidate 8 to successor 9 path. The coordinator must refuse this registered target. The test then uses an isolated governance caller, the [management adapter](pocket.mjs), an approved successor, a stopped-pool snapshot and the registry's verified digest change. An operator must resolve that change before registry control or retirement can continue. See the [results and scope](../../NEON-REVIEW.md#governed-market-rehearsal).

From the RangeSwap root with the archived images in place, run the following after checking the [scenario](market-keep.mjs), [market setup](../fees/test/rehearse.mjs), [fee claim](../fees/test/protocol.mjs), [registry activation](../registry/test/rehearse.mjs) and pinned dependencies.

```sh
set -eu
export RANGESWAP_POOL_DIR="$PWD/target/candidate8"
export RANGESWAP_REGISTRY_DIR="$PWD/target/registry/guarded9-main/build"
export RANGESWAP_CATALOG_DIR="$PWD/target/index/consent/build"
cdk-rsx test --artifact target/fees/guarded9/build/fees.manifest.json \
  --scenario services/upgrades/market-keep.mjs --pocket-ic "$POCKET_IC_BIN" \
  --output target/repeated-registered-keep.json
```

The [original receiver run](../../target/final9-market-retired.json) and [repeat](../../target/final9-retirement-repeat.json) used byte-identical receiver Wasm. Keep the original manifest as an independent checksum reference. This procedure tests one successor and one market in PocketIC. It gives no authorization for a fleet upgrade, an alternate predecessor or deletion of retired inventory.
