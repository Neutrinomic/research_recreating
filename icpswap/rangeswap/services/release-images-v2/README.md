# Installer uploader changes

This local J21 implementation replaces the two named uploaders for an installer-role [release image service](../release-images/README.md). [The design](ROSTER.md) defines the approval boundary. A controller chooses uploaders. An uploader stages and seals an image. Only the original separate approver can release it. The registry still checks and installs the approved bytes. No method changes controller settings, registry authority, pool custody, balances or deployment.

Use the [multi-installer client](../installer-roster/README.md) with a trusted host for multiple targets. Each service commits its own replacement atomically. A sequence of independent canister calls can partially complete.

## Before changing a roster

1. Confirm the network, installer principal, registry, separate approver, expected image, authenticated controller and two incoming identities independently. The operator must also check that the people controlling these principals are independent. Distinct IC principals alone cannot establish that.
2. Use the replicated `read_installer_roster()` and compare every field. The initial revision is zero. Retain the exact old service, registry, approver, revision, ordered uploader pair, session high water mark, approved version and optional staging manifest. Each manifest includes the expected complete SHA-256, declared length, prefix length, original uploader, session and seal state. Decline to sign an unexpected state. An unconfigured or factory-role service returns no roster. An anonymous caller or any caller outside the current controller list cannot read it.
3. Review any upload that will lose its owner. A remaining uploader keeps their current session. A removed owner immediately loses the right to append, seal or discard their staging. A sealed image remains inspectable. Activation and restoration of that identity are blocked while the orphaned session exists. The original approver can issue `clear_chunks(session, received, sealed)` for that exact state. The next eligible uploader starts a new session. Approved versions preserve the original uploader and bytes. If the approver is unavailable, progress can stop.
4. Sign `set_installer_admins(change)` for the reviewed service only. Include `next_first` and `next_second` along with all nine observed fields above. The new pair must contain at least one different principal. A simple reorder is rejected. An empty, anonymous, duplicated, registry, approver or service identity is invalid. The method is restricted to the authenticated installer controller.
5. On a missed reply, inspect the one-based record with `read_installer_rotation(revision + 1)`. Require the reviewed caller and the entire saved request. Confirm the current roster separately. A later rotation may have superseded the old one. A stale proposal with different terms requires a fresh review. Never substitute unverified query observations for replicated readback.

| Reply | Meaning and operator response |
|---|---|
| 0 | New receipt recorded. Verify the resulting roster. |
| 1 | Invalid pair, format or unchanged membership. Correct the proposal. |
| 2 | Stale state or a conflicting attempt. Read the actual receipt and roster. |
| 3 | Ineligible service role or blocked regrant. Check service identity and any pending cleanup. |
| 6 | Receipt space exhausted. Plan a reviewed migration. |
| 7 | Service paused. Check the controller's reason before resuming. |
| 8 | The same controller's exact earlier request was recorded. No new mutation occurred. |

The query forms `installer_roster` and `installer_rotation` are also controller-only. Guard or Wire rejections can occur before method entry. All eleven prior Wire contracts remain available. Compared with upstream `SwapPoolInstaller.setAdmins`, the roster is always a pair, factory governance has no automatic permission and image activation never follows uploader rights.

## Capacity and emergency response

The revision log holds 65,536 immutable receipts. Watch the current revision and migrate before it reaches the reported limit. The limit also stops new revocations. If an uploader becomes unsafe at exhaustion, a controller can immediately use the existing `set_dispatch_paused(true)` switch without uploader cooperation. This fences service mutations, including cleanup and approvals. It does not remove any role. Keep the service fenced and require an independently reviewed migration and safe resume procedure before enabling writes. No emergency increase of the receipt budget exists in this build. A successful ordinary KEEP resumes dispatch, so do not substitute a routine upgrade for that recovery procedure.

The separate cap of 16 retained approved images and maximum 4 MiB each still applies. [Arithmetic checks](../../verification/installer_roster/arithmetic/README.md) cover the stated scalar assumptions, terminal session numbers and capacity. These are bounds on logical records. Allocator behavior, compiler overhead and startup state require installed measurements.

## Verify the preserved transition

Only use disposable local PocketIC installations. Inspect the scripts and proof commands first. [The offline verifier](verify.py) needs the retained folders in this workspace. From this directory use Python 3.11 or later.

```sh
set -euo pipefail
python3 -I -B verify.py | cmp - evidence.json
python3 -I -B verify_workload.py | cmp - workload.json
(cd ../../verification/installer_roster/arithmetic && z3 Roster.smt2 | cmp - results.txt)
```

The [exact original release](../release-images/target/reviewed/build/releases.manifest.json) and [successor](../../target/installer13-roster/exact/checked/build/releases.manifest.json) were built on the same recorded path with RSX CLI 0.1.5. The predecessor directory has been restored and reverified. This V2 directory preserves all 63 exact application and proof inputs from the successor archive. The verifier checks the archive, all sealed output files, the predecessor pin, five additions and eleven preserved Wire contracts, and the PocketIC reports. The [machine-readable summary](evidence.json) pins both modules and the proof report. A newly built image at this sibling path has a different compiler identity. Never use a fresh sibling build as the pinned successor.

- The [42-check plan](../../target/installer13-roster/exact/checked/report.json) passed without skipped checks. The two finite models explored 81 image states and 2,216 roster states. All 22 requested witnesses were reached, and all 31 injected faults violated the intended invariants. The separate scalar suite checked 54 obligations, witnesses and controls. The native suite tested real append and replay across all 65,536 receipts. The SDK classifies general implementation correspondence as unresolved.
- The [two-stage KEEP](../../target/installer13-roster/exact/checked/roster-transition.json) retained fifteen existing approvals and a sealed 4 MiB session. It revoked that session's owner, checked both original and new clients, tested controller withdrawal, denied reactivation and regrant, then kept the blocked session through a second upgrade. The old approver cleared it. A replay after rotating back to the original pair left the latest roster unchanged. The trial also revoked a partly uploaded session and approved version sixteen under a replacement identity.
- A [separate populated upgrade](../../target/installer13-roster/exact/installer-upgrade.json) retained the active release during a pending registry install, verified old and new clients and confirmed the same target once. [An attempted downgrade](../../target/installer13-roster/exact/rejection.json) left stable state, a blocked owner and the pause intact. The original V2 client still cleared the blocked session and recorded another rotation.
- [The factory-role check](../../target/installer13-roster/exact/checked/no-factory-rotation.json) refused installer changes. The separate [full factory trial](../../target/installer13-roster/exact/checked/factory.log) read all 67,108,864 retained bytes. Neither trial installs the synthetic test payloads.

## Rehearse a fresh build

Use the pinned Rust toolchain, Node.js 24, Python 3.11 or later, Java 21, PocketIC 16.1 and the matching cached RSX CLI. Set absolute local paths for `TLC_JAR` and `POCKET_IC_BIN` and the required local PocketIC libraries. Keep the exact local fixture files in [the dependency list](proof/dependencies.sha256). Install only cached packages with lifecycle scripts disabled if dependencies are missing.

```sh
set -euo pipefail
export CARGO_NET_OFFLINE=true
npm ci --offline --ignore-scripts --no-audit --no-fund --prefix test
cdk-rsx skills sync --agent codex
(cd ../.. && sha256sum --check services/release-images-v2/proof/dependencies.sha256)
mkdir -p target
app=$(python3 -I -B stage_fresh.py)
cat "$app/proof/verification.toml"
```

The [staging helper](stage_fresh.py) copies the reviewed inputs into a private work directory. It preserves the models and tests and changes the predecessor-specific build and migration check into a fresh build and roster workload. It adjusts only the copied fixture paths. After reviewing the staged plan and commands, continue in the same shell.

```sh
cd "$app"
export ROSTER_REVISIONS=1024
cdk-rsx proof doctor
cdk-rsx proof check --offline --tlc-jar "$TLC_JAR" --pocket-ic "$POCKET_IC_BIN" --out-dir target/checked
```

For a direct fresh installation from this directory, choose unused names for the outputs.

```sh
cdk-rsx build --offline --locked --name releases --archive-sources --out-dir target/local
image=target/local/releases.manifest.json
cdk-rsx verify "$image"
ROSTER_REVISIONS=1024 cdk-rsx test --artifact "$image" --scenario test/pressure.mjs --pocket-ic "$POCKET_IC_BIN" --output target/local-pressure.json
```

## Local cost and limits

The [fresh-path plan](target/fresh-nkpe9xdj/target/checked/report.json) also passed all 42 checks. Its installation exercise used 1,024 rotations. It cannot certify the historical transition. The [workload record](workload.json) distinguishes each fixture.

The [growth rehearsal](target/pressure.json) on the exact successor changed the installer roster 8,192 times and replayed the first, second, midpoint and last receipts. It issued requests sequentially and observed no unexpected refusals. [Recorded measurements](target/pressure.log) include the overhead of the local test driver. The first 1,024 changes had median latency 4.09 ms and p95 5.80 ms. The next 7,168 had median 9.56 ms and p95 12.57 ms. Observed cycle decreases averaged 8.428 million and 8.432 million per change respectively, including status sampling. Reported heap stayed at 31,522,816 bytes. Different host load and PocketIC state can affect wall-clock time. No production capacity or service latency target follows from these numbers.

A fresh build in this sibling directory separately passed [factory retention](target/fresh-factory.json), [factory authority](target/fresh-roster-factory.json), [installer recovery](target/fresh-installer.json) and [1,024 rotations](target/fresh-pressure.json). The supplied tests assume authentic control and honest tools. The independent approver remains necessary for recovery. A controlled emergency migration, real administrative custody and a full 65,536-revision installed run remain unverified. Only local disposable instances were used.
