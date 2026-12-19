# V5 fee receiver for J19

**Automatic collection is off by default.** On the [local V5 candidate](target/exact/build/fees.manifest.json), disabling it removes the receiver timer. When enabled, a missed interval allows one step. The worker skips the other elapsed intervals. It still checks the original policy, generation, lease and payment evidence. A controller can inspect, resume and confirm a command with the [existing V4 client](../fees-v4/README.md).

The [current market tests](market/README.md) use the C14 pool, V5 registry and, for two runs, catalog V2. They cover 128 route identities, a conversion wait across upgrade, duplicate acknowledgements, settlement, retirement and a rejected downgrade. The [operator view](operator/README.md) distinguishes a price refusal before funding from a refusal after deposit. All tests are local to PocketIC. **This candidate is not cleared for real funds.**

## What to do when progress stops

1. Read `info()`, `status()` and `route_capacity()` as a controller. Check whether dispatch is paused, the registry snapshot is usable and automation is enabled. Check `active.id` before starting another job. An empty token list can mean discovery failed. Preserve the prior pool and ledger IDs.
2. Follow `route_cursor()` through all 256 token sides. The older byte cursor saturates at 255. Keep an independent record before the latest 512 completed commands rotate out. A route can remain available for exits after retirement. The [V4 discovery and sync codes](../fees-v4/README.md#operator-guide) still apply.
3. If `phase == 0` and `active.id != 0`, an operator owns the manual command. The first inherited wake stops polling. Inspect the original request and receipt. Use `advance` for the retained command or present exact ledger evidence to `confirm_transfer` or `confirm_pool` as applicable. Never resubmit a transfer because a reply is missing. Unavailable evidence can leave it unresolved. Recording a terminal result restores the automatic schedule when enabled.
4. For a price refusal, read the command, both ledgers and `balances(route,side)` before deciding what to recover. In the [expiry tests](lag/README.md), 100 input atoms remained in the receiver when the quote expired before funding. After deposit the same code 3 left 94 in the pool and 2 in staging. A separate withdrawal of 94 paid 92 net. The original deposit record stays at 94 after that withdrawal. Never count that historical amount as current credit.
5. For an automatic cycle with no outstanding command, `recover_worker` can cancel between steps using the current generation, phase and ID. Cancellation of a two-day swap delay [restored the earlier daily check](target/checked/wakeCancelDelay.log). It cannot undo a transfer. Forcing a fresh cycle advances a distant timer if automation is on. A forced cycle with automation off still needs explicit operator steps.

## Timing and recovery

| Retained state | Next automatic action |
| --- | --- |
| Disabled | No registration. An already committed call still needs its own outcome. |
| First enable or overdue check | Wait one minute. Check whether any collection interval is due. |
| Idle after a check | Wait until both the one-minute spacing and the 86,400-second eligibility interval permit another check. Default collection intervals remain 30 days for ICP and 180 days for other pools when the ICP cycle is due. |
| Active automated phase | One step per wake. A pending automatic callback excludes a second automatic step. |
| Waiting to convert | Honor `next_swap` and the one-minute spacing. A manually advanced phase may still receive an earlier wake that cannot trade. |
| Paused, then resumed | Process at most one overdue step. Missed intervals do not create an accumulated queue. |
| Reopened after KEEP | Rebuild one transient schedule from retained state. Do not recover a payment from elapsed time. |

Deadlines are earliest times. Repeating an accepted policy, or submitting a refused change, cannot push an existing wake back. A new task calculates time from delivery, so repeated latency can age a quote. The [timing calculation](lag/README.md) shows that even a hypothetical 250 ms per delivery can exhaust the final 300 seconds of slack in one full schedule. Keep the price and minimum checks enabled.

[Clock](src/wake.rs) belongs to the transient [app root](src/root/mod.rs). An alarm holds a weak reference. Cancellation invalidates its slot before the SDK drops the future. A terminal timer rejection before execution can rearm only while the same slot and root still exist. The worker publishes the next deadline after `take` and before its first peer call. This depends on the SDK being able to run cleanup. A missing callback, frozen canister or exhausted cycles can prevent progress. The timer alone cannot guarantee delivery.

## Measured effects

These measurements used an empty receiver with no routes or pending transfers. The [paired time-jump test](test/wake-cost.mjs) measures its debit above an identical paused receiver on the same subnet. The clock moves in one jump, followed by 24 rounds. Storage debits are included in both installations. The table subtracts the paused debit. These observations cannot be extrapolated to a day of ordinary traffic.

| Local interval | V4 cycles above control | V5 cycles above control |
| --- | ---: | ---: |
| Disabled for one minute | 19,254,230 | 0 |
| Disabled, six-hour jump | 4,736,297,718 | 0 |
| First eligible minute in this sequence | 19,248,130 | 19,257,812 |
| Six-hour jump before the next daily check | 4,736,332,286 | 0 |

The SDK reported its 250-call limit during the V4 jumps. Callback counts after drain were zero on both images. Inspect [V4 observations](target/checked/costBaseline.log) and [V5 observations](target/checked/costCurrent.log). Storage still costs cycles.

The [separate instruction profile](profile/README.md) starts each case on a fresh instance. In the [disabled view](profile/disabled.html), the remaining V5 execution is an explicit query marker. The receiver made zero replicated timer executions. In the [first eligible view](profile/first.html), V5 used 3,324 more timer cycles than V4, an increase of 0.017%. These fresh runs have a different setup from the paired time jumps.

[Two matched manual runs](growth/README.md) measured 3,710 additional cycles for a one-pool refresh, 84,314 fewer at 32 pools and 3,566 fewer for a governance payout at 32. Four simultaneous controllers yielded one successful start. These are receiver costs on a local replica. The [32-pool comparison](growth/compare.html) shows where the charges arose.

## What passed locally

- The [V5 build](target/exact/build/fees.manifest.json) installed as `c82cf9022495bfb5d4c91c1ed8046f11a5442331020695ae845e65a2f970db5f`. [Verified source archives and preflight](evidence.json) cover 460 candidate inputs, the same compiler policy, unchanged retained memory contracts, 28 unchanged Wire methods and byte-identical generated client files. [Isolated staging](stage.py) used read-only host paths, private build directories and no network. Versions share a package string. Select an image by manifest and Wasm digest.
- The [RSX plan](proof/verification.toml) passed [design checks](target/frozen/report.json) and [78 combined checks](target/checked/report.json), including 37 native tests in one check and 23 installed cases. Ten models explored 34,247 states with 60 witnesses and 39 deliberate faults. The [wake model](proof/Wake.tla) covers four actions from nine starting states. It explored 10,176 states. [Timestamp checks](proof/Wake.smt2) cover eight arithmetic properties and three deliberate counterexamples. These finite checks leave implementation correspondence unresolved.
- The combined plan retains the previous C13 pool, V4 registry and V1 catalog controls. Eleven common results match the V4 logs. [V4 to V5 KEEP](target/checked/wakeKeep.log) booked the original net 9 from block 10 without moving funds a second time. [V5 to V5 KEEP](target/checked/wakeManual.log) left a manually submitted 30 unresolved until block 7 was confirmed. The [second KEEP test](target/checked/wakeAgain.log) preserved the daily deadline. [V3 migration](target/checked/upgrade_large.log) and [downgrade rejection](target/checked/upgrade_reject.log) also passed. A rollback to a prior balance image is unsupported.
- The [25 current-market exercises](market/README.md) include a V4 to V5 upgrade with 128 routes and 257 retained commands. Only one claim had funds during that sweep. Route 127 still paid 96 after retirement. The separate settlement scenario paid 1,177 once. These scenarios overlap with the core plan and use different companion versions.
- The [registry V5 revenue replay](revenue.py) substituted only the receiver pins in the [existing scenario](../receipts/revenue/README.md). [Checkpoint](target/revenue-jat27jsg/checkpoint.log) and [genesis](target/revenue-jat27jsg/genesis.log) scans on a published ledger Wasm in PocketIC reproduced both original payments. Registry block 5 debited 60 and credited 57. Receiver block 15 debited 57 and governance received 54. The registry retained 28 for creators. Neither payment shows that any supply was burned.
- The [repository-wide evidence recheck](target/suite-F8eb9NXd/test.log) retained 22 exercised journeys and 263 classified public methods. Four original methods have no demonstrated counterpart. This is a union of local records on different builds.

## Recheck without a network

Inspect the scripts and [plan](proof/verification.toml) first. Use the prepared local workspace with the pinned CLI 0.1.5, cached Rust toolchain, Node 24, Python, TLC, Z3 and PocketIC. The local archive verifier pins the original host paths. These commands start no replica.

```sh
set -euo pipefail
export CARGO_NET_OFFLINE=true npm_config_offline=true
sha256sum --strict --quiet --check SHA256SUMS
python3 -IB stage.py --verify-only
python3 -IB recheck.py
python3 -IB test_evidence.py
(cd market && python3 -IB verify.py | cmp - evidence.json && python3 -IB test_verifier.py)
python3 -IB profile/verify.py
python3 -IB lag/verify.py
(cd growth && sha256sum --check --quiet evidence.sha256 && python3 -IB check.py ../target/growth-1B8uw5r6 | cmp - results.json)
python3 -IB operator/verify.py
```

To repeat the core plan and both archived payment paths locally, set `TLC_JAR`, `POCKET_IC_BIN` and the local library path. The market, operator, profile and growth guides give separate commands for their specific deployments. Keep the saved candidate, baseline and original receipts unchanged.

```sh
export RANGESWAP_POOL_DIR="$(realpath ../../target/candidate13)"
export RANGESWAP_REGISTRY_DIR="$(realpath ../../target/reg13-strict/final/build)"
export RANGESWAP_CATALOG_DIR="$(realpath ../../target/index/catalog-growth-v1/build)"
export CARGO_TARGET_DIR="$PWD/target/cargo"
run=$(mktemp -d "$PWD/target/repeat-XXXXXXXX")
cdk-rsx proof doctor
cdk-rsx proof check --offline --design-only --tlc-jar "$TLC_JAR" --out-dir "$run/design"
cdk-rsx proof check --offline --tlc-jar "$TLC_JAR" --pocket-ic "$POCKET_IC_BIN" --out-dir "$run/checked"
python3 -IB recheck.py --run "$run/checked"
python3 -IB revenue.py
```
