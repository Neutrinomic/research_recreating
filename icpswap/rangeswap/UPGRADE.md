# Populated KEEP rehearsal

For cross-release evidence see [the original build 8 transition](services/upgrades/FROZEN.md#actual-predecessor-and-successor). Only the separately compiled successor `e0a9d690` passed that populated transition. The fresh-install candidate `b4104e86` triggered a tested rejection and rollback on build 8. Check the exact module digests before selecting a pair.

## Same-image controls

[The upgrade scenario](test/upgrade.mjs) exercises J21 locally in PocketIC. It upgrades a running pool to a second installation of the **same prepared Wasm**, with the original pre-upgrade hook enabled and heap persistence set to KEEP. It uses two independently installed [test ledgers](peers/ledger/README.md), the pool’s generated Wire client and the [chunked management installer](test/chunked.mjs). No live canister or real tokens are involved.

## Three checkpoints

1. **A ledger callback is live.** Alice deposits 3,000 token0. The ledger commits and delays its response. The test uploads the image chunks before the transfer, then observes one pending SDK call callback at dispatch pause. The pre-upgrade hook refuses KEEP. The wallet debit is already reflected at the ledger. While dispatch remains paused the pool still shows zero spendable credit. Manual resume records exactly one funding receipt and 3,000 available. Alice uses that amount to open a position in [60, 180) and place an order at tick 120.
2. **The callback has retired but delivery is uncertain.** Bob's partial swap spends 3,015 out of 4,000. The refund is paid. The output ledger commits 2,992 net to Bob and returns unreadable bytes. With SDK callback counts both zero, the unresolved Takt task still prevents KEEP. The rejection run checks rollback of the module and stable memory, compares the full application snapshot, and verifies that a new receipt lookup cannot leave the paused canister. Manual dispatch resume lets Bob reconcile the saved transfer to block zero. The two ledger histories and balances are identical before and after that lookup.
3. **Transport and Takt have drained, and one business obligation remains.** The success run reconciles Bob’s output before upgrade. Bob’s next pull of 1,000 token1 receives an unreadable reply. Confirming the debit while the business is paused reserves a gross refund with no assigned execution. The operator sets withdrawal-only mode and pauses SDK dispatch. After KEEP, the original and successor clients read identical market state, initialized ticks, LP position, order, owner request numbers, receipts, pending claim, activity, operator role, Rechain record count and both physical ledger snapshots. Bob resumes the held refund through the old client. Without any manual dispatch restart on the successor, the ledger credits 997 net once. The test also checks conflicting and stale requests, owner isolation, role revocation and a fresh policy change.

## Run locally

From the app root, build the test ledger and install the pinned Node packages as described in the [fixture instructions](peers/ledger/README.md). Use Node 24, CDK RSX 0.1.5 and PocketIC 16.1.0. Set `POCKET_IC_BIN` to the local executable. Choose a fresh directory for each run. Review the commands and the scenario before executing them.

```sh
out=$(mktemp -d "$PWD/target/keep.XXXXXXXX")
cdk-rsx build --features local-fixtures --offline --locked --generated-dir services \
  --source-file target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm \
  --out-dir "$out/image"
image="$out/image/rangeswap.manifest.json"
cdk-rsx verify "$image"
cdk-rsx upgrade preflight --baseline "$image" --candidate "$image"
cdk-rsx upgrade rehearse --baseline "$image" --candidate "$image" \
  --scenario test/upgrade.mjs --output "$out/restored.json"
cdk-rsx upgrade rehearse --baseline "$image" --candidate "$image" \
  --scenario test/upgrade.mjs --output "$out/rejected.json" \
  --expect-rejection 'Takt shutdown requires drained physical and logical work'
```

Check both reports for `PASS`, `verified`, the exact baseline and candidate hashes, the scenario hash and PocketIC identity. The rejection report also requires `stableUnchanged` and the expected Takt error. The physical callback check runs inside both scenarios. Uploading the chunks during the delayed transfer gave the physical callback time to retire in an early experiment. Preloading them makes the physical check distinct from the logical one. The test deliberately fails if it misses the live callback.

## Evidence boundary

The development runs checked two images independently. The [first success](target/keep-allowed-3.json) and [rollback](target/keep-rejected-3.json) used Wasm SHA-256 `2e7d59141b564dfeed834d1f33d8907168d70f72763c43bd259bc55be18953be`. The [second success](target/keep-allowed-expanded2.json) and [rollback](target/keep-rejected-expanded2.json) used `c45871e6914a64c1e85f1fe965ac0dc7bb19f860528fdaabb3c9b1ba6882a359`. Both ran the final test script with SHA-256 `626212ec8ce95dfbb5236f21908e47ef98b4e19ab4f5a0ae541bb2d2bd75f46b`, written after those images were built. These local reports are disposable. Rebuild from frozen sources and rerun before relying on any release receipt.

The [upgrade model](proof/Upgrade.tla) also covers changed targets, controller authorization, late Reactor acknowledgements and failing post-upgrade validation under its own assumptions. This rehearsal covers the pool owner and two ledger fixtures, with a retained fill and no pending index transport. It compares visible history and record counts. It does not check private history bytes, archive certificates, a changed schema or workflow graph, a cross-version migration, a governance batch, recovery after hardware failure, or a full mainnet backup. A new release needs its own predecessor receipts, populated transition checks, rollback plan and operational review.
