# Registered pool upgrades and wallet recovery on build 14

**Registry V5 accepted all five reviewed build 13 to 14 paths in local PocketIC.** They include pools that started on builds 9, 10, 11, 12 and 13. Users keep the same pool, creation, ledger identities, positions and wallet receipts. After an upgrade they can use [owner activity](services/owner-activity/README.md) to review balances and unsettled transfers. Only the pool adds a query. The registry retains its 59 Wire methods, prior journal encodings and existing governance rules.

This is local evidence for J17, J18 and J21 of the [service specification](../SPEC.md). A passing rehearsal establishes compatibility for the images it exercised. The [release blockers](IMPLEMENTATION.md#release-blockers) still apply.

## Check the path before installing

Start with the exact installed Wasm digest and the registry’s record for the original creation. The [pool archive comparison](services/registry14/pool/archive.json) gives the full digests. The links below open the successor manifests. The last two columns describe the registered LP fixture. Every row includes two deposits. The last two operations open another position and close an earlier one after retirement.

| Current image | Supported KEEP image | Earliest enrolled build | Owner records before | Owner records after |
|---|---|---:|---:|---:|
| `candidate13` | [upgrade1314](target/upgrade1314/rangeswap.manifest.json) | 13 | 3 | 5 |
| `upgrade1213` | [upgrade121314](target/upgrade121314/rangeswap.manifest.json) | 12 | 3 | 5 |
| `upgrade111213` | [upgrade11121314](target/upgrade11121314/rangeswap.manifest.json) | 11 | 3 | 5 |
| `upgrade10111213` | [upgrade1011121314](target/upgrade1011121314/rangeswap.manifest.json) | 10 | 66 | 68 |
| `upgrade9111213` | [upgrade911121314](target/upgrade911121314/rangeswap.manifest.json) | 9 | 66 | 68 |

The fresh [candidate14](target/candidate14/rangeswap.manifest.json) and `upgrade1314` contain identical Wasm. They have separate manifests. The registry accepts this new digest only from `candidate13` and requires an actual governance-issued upgrade. A reinstall, skipped registration or later change back to the original controllers cannot establish continuity. The other four successors have distinct digests.

The [registered batch coordinator](services/upgrade14/README.md) exercises the five approved paths. It checks the registry revision before each action, preserves the original permissions and compares both local token ledgers even while the pool is stopped. A missing registration reply holds the next pool until the original creation and new pin are confirmed. For a [connected direct upgrade](services/upgrade14/connected/README.md), preserve the original peer enrollment and verify the catalog while the pool is stopped. Refresh its ownership publication after reopening. A [separate recovery run](services/upgrade14/returns/README.md) preserved six current return records. Both owners retained their staging balances and the pending withdrawal stayed reserved. The [order tests](services/upgrade14/orders/README.md) also preserve the original input and current token mix separately, including when a trade moved the price inside the range before maintenance.

### Operator procedure for a local rehearsal

1. Confirm the registry, pool, creation, approved release and two controllers. Resolve any outstanding batch for that creation. Preserve balances, owner receipts, obligations and governance observations. Test the exact images with populated state before any further action. Use the existing business and dispatch fences.
2. Keep the existing memory and service identities. With a build 14 pool, the [V4 registry](REGISTRY13.md) refuses the new registration. Use its [verified V5 successor](target/reg14-strict/final/build/registry.manifest.json). An upgrade to the registry does not install a pool or grant a new authority.
3. Review the approved successor digest and the current registry revision. Submit `record_pool_upgrade` once for that creation, pool, prior digest, new digest and revision. The registry fetches management history and status itself. It checks the active creation and must observe exactly one intervening replicated activation call. A concurrent call can invalidate the observation.
4. **Serialize confirmations per pool.** On a lost response, read `pool_by_creation`, `metadata` and the authorized `pool_profile`. Check the original creation, target digest and revision. If both clients confirm the completed transition, stop. A missing profile alone says nothing about whether an earlier request is still in flight. Preserve the fence while the outcome is uncertain.
5. Confirm each intermediate registration before the next deployment. In the [skipped registration trial](target/reg14-strict/final/installed/rotation14-skipped.log), two installations succeeded and neither later request could repair the missing registration. The original pin survived and retirement remained blocked. Keep the original identity and investigate missing evidence. Approving another digest does not fill the gap.
6. Compare pre-upgrade and post-upgrade balances and open obligations. Check the original client’s history and the current owner feed. Restore the authorized policy only after the state and registration agree. A retired pool remains available by its original ID for owner exits.

The [reconnection test](services/registry14/reconnect/README.md) discarded one successful ingress ticket on the longest path. Both clients observed revision 21 advance to 22. Four repeated attempts left the pool version, balances and ledger block counts unchanged. Retirement then paid the LP 2,996 and 2,997 net in the respective assets, once each.

## What the wallet shows after a lost reply

The [wallet check](services/registry14/owner/check.mjs) ran twice against a pool provisioned by V5 and two local DFINITY ledger modules. Both runs produced [the same report](services/registry14/owner/target/primary.json). The wallet made 30 read-only activity queries per run. It traversed all seven admitted requests, including a gap at request 5. The fixture performed recovery separately.

| Request | Before reconciliation | After reconciliation |
|---|---|---|
| 3, withdrawal to a subaccount | Paid 196 net at block 6 | Same original receipt |
| 7, later withdrawal to the same subaccount | 198 held, no confirmed debit | Still held. Block 6 belongs to request 3 |
| 8, deposit by allowance | Funding outcome unknown, zero available from this deposit | Archived block 5 verified, 100 credited once after a 3-unit fee |

The stale page continuation failed after settlement. A new read showed only request 7 in the pending view. The controller’s acknowledgement of eight completed transactions left the wallet’s history, credit and hold intact. A different signed wallet could not substitute its own results. The [seven ledger scenarios](services/registry14/ledgers/README.md) separately cover queued and provisioned pools, archived receipts, partial fills and funding recovery. They used test balances and local subnet keys. The creation fee ledger is a fixture.

## Verification and limits

- The [TLA+ model](verification/rotation14/README.md) covered 2,040 distinct states with ten witnesses and eleven deliberate faults. Z3 checked twenty obligations, fifteen valid histories, a maximum-version case and twelve controls. Registration at a later point along a branch gives a shorter valid history. All fifteen were checked in the model and in native tests. Five complete paths were exercised on installed pools.
- The [native replay](services/registry/src/book/rotation14_tests.rs) compared all 42 previous action encodings and intermediate state projections from [two captures](services/registry14/capture.py). Tag 20 adds three intermediate deployments, newest first. Tag 19 still carries two. Existing direct-only batch commands retain their original reply requirements. Older history entries do not gain retroactive authorization.
- The [120-check suite](services/registry14/proofs.json) covered 16 bounded models, 72 controls, 54 Rust tests in one native command, a build and 30 installed checks. Its separately built Wasm differs from the upgrade candidate. The [30 repeated scenarios](services/registry14/regression.json) use the exact V5 candidate and compare the prior assertions, stage results and tick counts while requiring the new artifact identity.
- [Fifteen additional registry runs](services/registry14/installed/evidence.json) included six V4 to V5 KEEPs and nine fresh V5 runs. The [longest route](target/reg14-strict/final/installed/rotation14-chain.log) retained 64 LP positions and two existing governance observations. Three more observations completed after the upgrade. A separate [20-case pool campaign](services/registry14/pool/rehearsal/README.md) checked interrupted exports, foreign ledger recovery, retained orders, held payments and denial of unfenced upgrades. That campaign used a test registry principal.
- The [archive check](services/registry14/registry-archive/README.md) verified V4 and V5 sources, artifacts, layouts and Wire bindings. The initial alternate Cargo directory changed the compiler identity. Using a private copy of the cache at the original path restored the exact compiler policy without an alias. The build helper then rejected its own unnormalized output path while printing digests. After correcting that path, independent CLI verification and preflight reproduced the original successful receipts. A [second build](services/registry14/rebuilt.json) with the corrected helper reproduced all 788 source records and 18 of 19 output files byte for byte, including the prepared Wasm and the archive. Only elapsed build time and the output directory differed in the build record. V5 added 8,429 Wasm bytes and 128 static bytes. The initial allocation stayed at 31,522,816 bytes.
- The [local profiler](services/registry14/profile/README.md) measured the final confirmation only. After removing the status probe it cost 46,885,686 registry cycles on the direct path and 48,275,732 on the longest. Two concurrent conflicts and one serial retry cost roughly three times one confirmation. Position count and history depth changed together. These measurements do not establish throughput or a production budget.

The [authority tests](services/registry14/authority/evidence.json) checked the four open factory methods on a fresh V5 registry and across V4 to V5 KEEP. Four caller roles tried five requests each, including removal of each required pool controller. All were refused. Both pools kept the same controller pair, and an allowed role grant still worked. A 100-unit owner withdrawal paid 97 once after a 3-unit fee in each run. These checks cover refusal and continued access to funds. They grant no controller or origin authority and do not involve an installer canister.

The [management adapter](services/registry/src/rotation.rs) requests at most 20 changes. The longest path needs six deployment events. More than fourteen intervening setup events before enrollment can hide its anchor. Truncated history, conflicting controllers or an interrupted chain can therefore leave a pool unable to complete registration. The model assumes truthful management responses and cooperative controllers. Universal correspondence between the Rust implementation and model remains unresolved. The registry has finite edit and recovery budgets. No mainnet testing was performed.

## Recheck locally

The [verification script](services/registry14/recheck.sh) reads the saved results. The [rehearsal script](services/registry14/rehearse.sh) runs 15 registry scenarios and the additional wallet recovery scenario on new disposable PocketIC installations. It compares all 16 reports with the original runs. Review these scripts and their imported scenarios before using them. They require the original paths, pinned inputs, cached Node dependencies, PocketIC and RSX CLI 0.1.5 in this workspace. The saved files under `target` are part of the evidence.

From the RangeSwap application directory, run the checks separately.

```bash
bash services/registry14/recheck.sh
bash services/registry14/rehearse.sh
python3 -I -B services/registry14/regression.py --run repeat01 | cmp - services/registry14/regression.json
```

Use a fresh alphanumeric name for each additional regression run. See the [proof instructions](verification/rotation14/README.md), [ledger replays](services/registry14/ledgers/README.md#recheck-the-archive) and [lost-reply rehearsal](services/registry14/reconnect/README.md#reproduce) for their separate local commands. The [release builder](services/registry14/build.py) needs exclusive use of the original registry source and compiler cache paths while checking the predecessor. It does not need to run to recheck these reports.
