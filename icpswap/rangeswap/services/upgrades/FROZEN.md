# Candidate 8 to candidate 9

**Use the dedicated successor for local testing of original 8.** The [original pair](target/frozen89/rollback89.json) failed RSX admission in PocketIC. Candidate 8 retained the original state, remained dispatch-paused and served an old-client withdrawal exactly once after manual resume. The separate aligned build experiment demonstrates a supported development workflow. Its artifacts cannot upgrade this frozen candidate 8. A separate [original-root build](../../target/upgrade89/rangeswap.manifest.json) passed a populated upgrade of the actual candidate 8. The two candidate 9 builds have different digests.

The subsequent [registered market rehearsal](../../NEON-REVIEW.md#governed-market-rehearsal) carries the same supported pair through a fee claim, governance snapshot, recorded digest change, retirement and owner withdrawals on one local subnet.

## What was exercised

The [scenario](frozen.mjs) installed the original prepared images with default features and asserted the fixture-only `configure` method was absent. It used the real pool registration entry points and two controller identities with a simulated registry caller. Both ICRC ledger canisters began with empty vaults. Alice funded 7,000 units of token 0 and 3,600 of token 1 over ICRC-2, minted an active LP position and placed an upper limit order on a second LP position. Bob funded and completed a 1,000-unit swap. Both LP positions and the order remained in the book.

The controller switched to mode 2, paused dispatch, checked pending Takt and Reactor counters and observed an empty payment queue. The test read all 20 local Rechain blocks, LP ownership, ticks, bitmaps, order visibility, swap and funding receipts, activity, authority, replay watermarks, allowances and both complete fixture ledger histories. The two vault balances equalled inventory plus users' available balances. Tested receipts were settled. No live continuation was migrated.

A failed KEEP had to leave the prior module, controller pair, stable memory, business mode and SDK pause intact. The original client reread every captured projection before manual resume. For a successful KEEP, dispatch had to resume automatically and both generated clients had to read the same retained values. Repeating the previous commands produced no ledger effects. Changing a reused swap ID's amount was refused. After reopening, Alice withdrew 500 gross units with the old client. Replaying that request produced exactly one outgoing ledger block in total. The original Rechain prefix remained identical.

## Results

| Baseline | Target | Observed outcome |
| --- | --- | --- |
| [Original 8](target/frozen-verify8.json) | Original 8 | [KEEP succeeded](target/frozen89/same8b.json) |
| [Original 9](target/frozen-verify9.json) | Original 9 | [KEEP succeeded](target/frozen89/same9b.json) |
| Original 8 | Successor 9 built at the original 8 root, `e0a9d690` | [KEEP succeeded](../../target/release89.json). Both client projections matched and the old client paid one withdrawal |
| Original 8 | Original 9 | [Normal attempt trapped](target/frozen89/pair2.log). [Expected rejection and rollback passed](target/frozen89/rollback89.json) |
| Original 8 | Rebuilt 8, same application source | [Rejected and rolled back](target/frozen89/same-source8.json) |
| Original 8 | Rebuilt 9 | [Rejected and rolled back](target/frozen89/original8-rebuilt9.json) |
| [Rebuilt 8](target/frozen89/verify8.json) | [Rebuilt 9](target/frozen89/verify9.json) | [KEEP succeeded](target/frozen89/aligned89.json) |

The [offline checker](audit-frozen.mjs) linked every receipt to the exact scenario, manifest and Wasm hashes. The [comparison](target/frozen89/comparison.json) records all four image identities. The frozen Wasms begin `0fc2f50b` and `b4104e86`. The two rebuilt Wasms begin `fc08f23d` and `2470da7d`. Rebuilding each version preserved its own generated Wire clients, codecs, runtimes, toolchain receipt and memory report byte-for-byte. The comparison also checks each original manifest’s Rust and design source records, build script, Cargo files and toolchain against the staged inputs. Both original Takt workflow definitions and their Rust workflow directories were unchanged across these two versions.

## Why the separate fresh-install build failed

The [preflight](target/frozen89-preflight.json) found a compiler policy mismatch. Of the 26 effective policy identities, only `compiler/wasm64-unknown-unknown` differed between the original builds. Their recorded workspace and target paths were under `target/src-candidate8` and `target/src-candidate9`. Rust flags outside path remapping matched. The frozen KEEP trapped with `root catalog rejected`. The control using the same candidate 8 source at another path also rejected the old image. Matching the application layout or Wire response alone cannot establish compatibility.

The pinned CLI 0.1.5 has no documented logical workspace-root override. Its builder canonicalizes the manifest, Cargo workspace root and Cargo target directory, then generates the source remapping flags. The output name and artifact directory do not change the workspace identity. The SDK's consumer guide under “Build a supported KEEP candidate” requires matching real paths for app-only builds. Run `cdk-rsx build --help`, `cdk-rsx docs cdk-rsx docs/consumer.md` and `cdk-rsx docs cdk-rsx-store docs/upgrades.md` with that pinned installation.

In a fresh directory under this service, an offline locked build compiled the candidate 8 sources, verified the completed receipt, then replaced only the staged source copy with the candidate 9 sources. The second build used the very same absolute paths and `--upgrade-from` pointing to the rebuilt 8 manifest. Its [preflight matched](target/frozen89/aligned89-preflight.json) and populated KEEP passed. A second ordinary [build against the original 8](target/frozen89/against-original8.log) failed the compiler policy check and published no manifest. This experiment only wrote under the upgrades service. It left both original artifact directories intact. No compatibility alias, edited artifact or overridden admission check was used.

## Supported migration path and limits

To qualify a replacement for the **actual** baseline, reproduce candidate 8's original absolute app, Cargo home, target, toolchain and Rust-source paths in a separate controlled build environment. Use the same CLI and resolved features. Build the candidate 9 source with `--locked --upgrade-from` bound to the exact original 8 manifest at its recorded path, using a fresh output directory. Verify the new receipt, require a matching or independently qualified policy, then rehearse the original 8 against that exact output. A different compiler class requires independent SDK qualification for the exact build pair and its reviewed compatibility registry. No such approval was provided. If the owner catalog also changes, follow the Store guide's explicit predecessor and owner conversion process. A prior declaration alone does not grant compiler compatibility.

This experiment did not exercise a live registry digest transition, authorize a registry release, verify remote certificates, replay a reducer on a new projection or migrate pending work. The [batch coordinator](README.md) continues to refuse a module change on a registry-managed pool without a governed transition. A ledger cannot be rolled back by restoring pool memory. No live deployment was attempted.

## Actual predecessor and successor

The following local run used the preserved candidate 8 manifest and its original build root. The temporary source directory was moved aside intact. A fresh copy of the archived candidate 9 source and the pinned ledger fixture occupied that root for the offline, locked build. The output went into a new directory. No compatibility alias was used. The original source was restored. The [baseline verification](../../target/check89-baseline.log) and [successor verification](../../target/check89-successor.log) were each performed with their corresponding source in place.

Direct verification of the successor while the prior source occupies the build directory fails because that tree lacks the new files, including `src/activity/batch.rs`. The [offline verifier](../../tools/verify_successor.py) independently checks the three exact source archives without writing them back to the build path. From the project root run `python3 -I -B tools/verify_successor.py`. It validates [1,130 inputs for the successor](../../target/release89-check.json), 19 outputs per image, both client rehearsal outcomes, the predecessor manifest digest, and 14 separate fresh installations of the successor. All 58 application inputs in the two candidate 9 bundles matched. This covers the pool and its fixtures. An installed registry must independently authorize and record any module change.

## Recheck locally

From the service directory, use the pinned CLI, Node dependencies and reviewed PocketIC binary described in the [runbook](README.md). The machine-local release and receipt directories must remain available. Review the scenario and its imported pool and ledger fixtures before running.

```sh
old=../../target/candidate8/rangeswap.manifest.json
next=../../target/candidate9/rangeswap.manifest.json
out=$(mktemp -d "$PWD/target/frozen-check.XXXXXXXX")
cdk-rsx verify "$old"
cdk-rsx verify "$next"
cdk-rsx upgrade preflight --baseline "$old" --candidate "$next"
```

A compiler mismatch exits nonzero. Record it before the deliberate local rejection control. Only use the following exact expected trap for this known negative case.

```sh
cdk-rsx upgrade rehearse --baseline "$old" --candidate "$next" \
  --scenario frozen.mjs --expect-rejection 'root catalog rejected' \
  --output "$out/rejection.json"
cdk-rsx upgrade rehearse --baseline target/frozen89/rebuilt8/rangeswap.manifest.json \
  --candidate target/frozen89/rebuilt9/rangeswap.manifest.json \
  --scenario frozen.mjs --output "$out/aligned.json"
node audit-frozen.mjs
```
