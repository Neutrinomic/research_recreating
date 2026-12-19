# Indexed retirement refunds

This J22 client reads a retired pool through its full indexed inventory and pays one owner-approved asset at a time. It combines the [retirement stream](../../retirement-stream/README.md), [guarded exit](../../guarded-exit/README.md) and [existing refund journal](../README.md). Every refund targets the signing owner's default account on the original pool. The operator never signs for the owner. Successful inventory checks cannot authorize clearance, a sweep or an upgrade.

## Controller review

Start from an independently trusted registry record for the original creation. Check controller membership, installed image and network trust before constructing the adapters. Use the complete [stream scope](../../retirement-stream/README.md) with canonical principal strings, both ordered ledger IDs, tier, spacing, creator, controller list, SHA-256 digests of the verified Wasm and trusted network root, the current canister version and `operator_health.records` as revision. A replacement using the same market key cannot take custody of these claims.

```js
import {inspectOwner} from './inventory.mjs'

const slip = await inspectOwner(scope, controller, owner, {
  maxPages: 256,
  progress: p => showProgress(p.consumed, p.phase)
})
```

`maxPages` bounds one chunk at 1–4,096 data pages. Each chunk checks the original canister and book version, including at the end. The controller supplies authenticated queries and read-only management status. The adapter follows the inventory, open-obligation and recovery indexes, including empty return pages. The progress callback sees counters only. A complete scan returns the selected owner's totals, holds, dust and counts. Keep this data private. No partial owner slip is returned. A stopped process or changed observation requires a new scan, since only this process holds the chunk key and the matching owner observations. A busy pool may repeatedly invalidate the scan.

## Owner wallet

Use one private, durable directory per network, original pool and owner. Reuse an existing refund job's directory, including after a lost response. Maintain the same network binding throughout. The inherited journal depends on atomic hard links and file and directory synchronization. It records economic terms and revision before dispatch. The wallet should retain the signed Wire payload separately if a full guard audit is needed.

```js
import {indexedRefund} from './client.mjs'

const job = indexedRefund({identity, owner, actor, ledger, now, directory})
const preview = await job.preview(slip, expires)
const result = await job.authorize(slip, expires, async plan => {
  const arg = actor.wire.withdraw_guarded.encodeRequest([plan.request])
  return wallet.reviewAndConfirm({plan, arg, method: plan.method})
})
```

- Supply trusted `identity` with `pool`, `registry`, `creation`, `ledgers`, `network` and `wasm` independently of the operator slip. The authenticated actor provides `principal`, `canisterId`, `network`, `wasm`, the installed `wire` method table and `call(method,...args)`. The adapter must keep these bindings trustworthy. The operator slip is data, never spending authority.
- `ledger(principal)` returns the verified selected ICRC actor. `now()` and `expires` use Unix nanoseconds as bigints. Choose an expiry within one hour. Atom amounts, fees, gross, net and IDs are exact bigints.
- Review the original creation, network, owner, selected ledger, destination, amount, fee, net, expiry and protected attempt cost. Only literal `true` for the unchanged plan permits admission. Each guarded withdrawal takes the full selected available amount. It cannot consume a hold. A protected transfer refusal still consumes an attempt. A guarded endpoint is required. A failed request never triggers a fallback.
- This refund job pauses for any selected owner reservation, open position, order, unresolved funding, unsettled operation, open staging or foreign return, or exit-policy hold. Resolve those claims separately. A fee change requires reviewing the original pool's fee refresh separately. Available credit at or below fee remains dust. A second eligible asset requires a new inventory and approval after the first settles.
- The wallet repeats its balance, policy, identity, inventory revision, fee and capacity checks. At admission the pool checks the signed owner terms, mode, attempts and policy epoch. The global inventory revision and management version are review observations. An unrelated change after the final query need not cause a refusal.
- A lost response leaves a durable intent. Inspect `await job.history()` and `await job.recover(asset)`. For an unknown payment with authenticated ledger evidence use `await job.recover(asset, block)` and inspect again until the original operation reaches a final state. A verified hint can leave work pending. An absent, mismatched or disputed receipt cannot authorize another withdrawal. Only a definitive refusal or decline permits a fresh review for that leg. Never reset a journal to escape uncertainty.

## Method coverage

| Role | Methods |
| --- | --- |
| Controller | Management `canister_status`, pool queries `operator_health`, `operator_limits`, `metadata`, `pool_terms`, `retirement_inventory`, `open_obligations`, `recovery_obligations` |
| Owner reads | `staging_subaccount`, `metadata`, `pool_terms`, `balances`, `positions`, `operation_page`, `admission_capacity`, `operation`, selected ledger `icrc1_fee` and `fee_refresh_after` on fee mismatch |
| Owner updates | `withdraw_guarded`, `verify_receipt`, `reconcile_at` |

## Reproduce locally

Use Node 24, RSX CLI 0.1.5, Java with TLC 1.7.4 and PocketIC. Review [the plan](proof/verification.toml), scripts and [pinned support files](proof/dependencies.sha256). The pinned parent packages, ledger fixture and candidate11 prepared outputs must already be present. Set `TLC_JAR`, `POCKET_IC_BIN` and `POCKET_IC_LIBRARY_PATH` to local paths. Run in this directory with fresh output paths.

```sh
npm ci --offline --ignore-scripts --no-audit --no-fund
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir target/design-recheck
cdk-rsx verify ../../../target/candidate11/rangeswap.manifest.json
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir target/recheck
```

The full plan runs the model and seven fault controls, verifies dependencies, runs [wallet tests](client.test.mjs), [generated scale checks](scale.mjs) and the [installed scenario](scenario.mjs). To repeat the latter alone run

```sh
cdk-rsx test --artifact ../../../target/candidate11/rangeswap.manifest.json --scenario scenario.mjs --output target/recheck-installed.json
```

The generated test checks the final row of a 1,089,632-item inventory under a 38 MiB heap limit. It does not measure canister capacity. The installed test starts with zero balances in both vaults, creates 81 indexed positions, checks stale and altered consent, reconciles a committed 1,000-atom payment after restart, preserves fee-sized dust and completes both assets for a second owner. See [the evidence summary](evidence.json) for exact hashes. These are bounded local checks. They do not prove universal implementation correspondence, full-scale installed performance or eventual delivery.
