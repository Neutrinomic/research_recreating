# Wallet activity after a reconnect

A wallet can now answer two questions in one local pool query. How much can I spend, and which transfers still need attention? The [reader](client.mjs) shows the caller’s ordinary trades, deposits, withdrawals, liquidity changes, orders and both full-withdrawal renewal sequences. It issues only `owner_activity` queries. No approval, retry, reconciliation or transfer runs when the wallet opens a page.

For an unknown withdrawal renewal, open the [receipt finder](../receipts/finder/README.md) with the original ledger and request number. It also handles the separate staging return records. Looking up a block leaves the payment untouched.

## Read one pool

Obtain the original pool, registry, creation number and two ledger principals from the trusted listing for this wallet session. Keep the same pool when it retires. A replacement pool for the same pair has different balances and receipts. Pass the generated [Wire bindings](../../target/candidate14/rangeswap.wire.ts) and an authenticated query transport bound to that pool and wallet. The principals here are `@icp-sdk/core` Principal objects. Creation and token amounts use `bigint`.

```js
import {ownerActivity, ActivityChanged} from './client.mjs';

const activity = ownerActivity({owner, pool, registry, creation, ledgers, wire, query});
const first = await activity.page({pendingOnly: true, limit: 32});
showBalances(first.assets, first.pendingFunding);
showTransfers(first.rows);
let cursor = first.next;

async function showOlder() {
  if (!cursor) return;
  try {
    const page = await activity.page({cursor, pendingOnly: true, limit: 32});
    showTransfers(page.rows);
    cursor = page.next;
  } catch (error) {
    if (!(error instanceof ActivityChanged)) throw error;
    cursor = null;
    clearTransfers();
    showRefreshPrompt();
  }
}
```

The display functions stand for the integrating app’s controls. For full history use `pendingOnly: false` from the first page. Keep “Show older” available while `next` is present, even when the visible page has zero rows. The cursor belongs to this reader and filter. Discard it on reconnect. On account or network changes call `activity.invalidate()`, clear the screen and construct a new reader. Invalidation also rejects late responses.

### Interpret a transfer

| Display | Meaning and remedy |
|---|---|
| Available | Pool credit eligible for use subject to policy. Use the latest balance. A historical credit might already have been spent. |
| Reserved | All undelivered outgoing gross for that asset, including fees. Never subtract it a second time from available. Holds, disputes and uncertain sends remain here. |
| Pending funding | Number of incoming operations awaiting a decision. A pending deposit contributes no outgoing reserve. |
| Paid | A confirmed block can be zero. `chargedFee` and `confirmedNet` count confirmed charges and payments only. Zero confirmed does not rule out a lost reply. |
| Dust or released | The gross was kept or returned to the pool. Check today’s available balance before preparing another action. A refused incoming transfer produces no pool credit. |
| Fee hold | Review the agreed fee. A definitive refusal may permit a return of the original gross or resumption under the original terms. A renewal has different rules. Check the current leg first. |
| Unknown or disputed | Keep the reservation. Find the exact transfer on its original ledger and verify the evidence. Never retry because of elapsed time. Escalate a conflict. |
| Automatic order exit | The pool worker initiated the exit. It consumed an ordinary request number. Refresh the owner’s high-water mark before preparing the next request. |

Use `row.transaction` with the pool identity for display. Keep `row.request` for any later lookup. An ordinary deposit, a renewal on token 0 and a renewal on token 1 can **all be request 1**. The [upgrade case](target/checked/keep.log) found them at transactions 1, 32,785 and 32,786. Identifying them by number alone could lead a wallet to act on a different transfer.

For unknown ordinary legs inspect `operation(id)` and the specific leg. For renewals use `renewal_status(zero_for_one, id)` and verify the matching ledger. [Receipt checks](../receipts/README.md) and [withdrawal renewal](../renewals/README.md) describe recovery. The reader shows the intended recipient, subaccount, agreed fee, state, next actor and guidance per leg. Any suggested method is informational. Recheck authorization, the original terms, the individual operation, and independent ledger evidence before signing. An owner query is an observation. It is not a certified ledger receipt.

## Pagination and consistency

The [query](../../src/book/owner_activity.rs) takes an inclusive `through` vector, a limit from 1 to 32 and a pending-only flag. It derives the owner from the caller. Anonymous callers, the management principal, unconfigured pools, malformed cursors and invalid limits return no page. A valid wallet with no account receives an empty page. The wallet reader requires a registry activation. It rejects missing or mismatched identities.

- Empty input opens the newest page. A three-element vector bounds ordinary, token 0 renewal and token 1 renewal IDs in that order. Zero closes a sequence. Explicit `[0,0,0]` selects nothing. Empty **output** means finished.
- Each page examines at most the requested number of this owner’s admissions. It compares the largest remaining slot from each sequence. It never walks the pool’s entire history or scans another owner’s rows. Every inspected row uses budget, including a settled row excluded by the filter.
- The next vector carries the actual remaining heads. A later append to any sequence stays out of that walk. The wallet checks descending transactions, sequence bounds and accumulated reserves. On the final page the incoming count and both reserved totals must match the header.
- Rechain height, balances, permissions and pause state must agree across pages. A write by a different owner can force a restart. A busy pool can delay a complete walk. Takt can change its live display of a sent transfer to unknown without a new financial decision. Recheck current status before acting.
- The [original queue](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapPool.mo#L588-L609) totals only waiting withdrawals. This view counts all outstanding reservations. It gives no FIFO rank or delivery estimate. The separate staging and foreign-token return journal, creator wallet and controller export each retain their own recovery paths.

## What was checked locally

| Evidence | Result |
|---|---|
| [Build comparison](archive.json) | Fresh and KEEP builds produced identical Wasm. All 105 earlier Wire methods and the constructor retain their contracts. One caller-scoped query was added. Both Takt workflows, Rechain action encoding and retained memory declarations are unchanged. |
| [Finite designs](proof/verification.toml) and [merge arithmetic](../../verification/owner_activity_bounds/README.md) | Three finite models reached 1,200 states and 20 witnesses. All 22 deliberate model faults were detected. Z3 checked 46 arithmetic obligations, 11 witnesses and 20 controls. Two independent scans agreed on 9,710 pages. |
| [Native tests](target/checked/native.log) and [client checks](target/checked/wallet.log) | 116 Rust tests passed. One certified-history test uses a separate fixture. Eight wallet tests cover identity, invalidation, stale pages, block zero, automatic exits, incorrect totals and malformed receipts. |
| [Wire budget](target/checked/width.log) | The maximum synthetic reply with all optional fields present measured 10,406 bytes. The maximum valid request measured 34 bytes. A one-byte-short reply budget failed both encoding and decoding. |
| [Fresh activation](target/checked/fresh.log) | The wallet passed 13 checkpoints across 47 operations, including a lost funding reply, subaccount payout, dust, fee hold, empty filtered page, reconnect, pause, recovery and exit after retirement. |
| [Controller and ledger comparison](target/checked/matrix.log) | Four callers saw the right subset of 29 transactions across all six trader routes and nine liquidity commands. The controller archive was independently compared with both local ledgers. |
| [Populated upgrade](target/checked/keep.json) | Build 13 retained a fee hold, a paid renewal and ordinary requests through the maximum unsigned 64-bit ID. Build 14 added the other renewal, reconciled its lost reply once, then paid the held withdrawal once. The pool ended at 32,786 admissions, with no pending operations. |
| [Proof report](target/checked/report.json) | All 24 plan checks passed. The [recheck](recheck.py) also checks the independent arithmetic supplement. [Controls](controls.py) rejected 23 altered reports and logs. |

### Cost and regression results

The [repeated profile](cost/README.md) used 32 ordinary operations with one pending deposit and one uncertain payout. For a dashboard that needs recent activity, balances and pending funding together, the new query used **25.52% fewer instructions** than three separate build 13 queries. For ordinary history alone, keep using `operation_page`. The expanded view used 19.94% more instructions than the old history query by itself. The pending-only reply used 245 bytes including its request.

The four fresh runs agreed on the measured instructions and payloads for each build. The new image used the same number of Wasm memory pages and 23,451 more bytes of total reported memory. The local idle estimate rose 0.034%. The query profiler reported no cycle charges. This sample establishes neither billed savings nor sustained capacity.

The [regression runner](regression/README.md) repeated all 28 earlier fresh pool tests on build 14. Six liquidity and renewal comparisons preserved the checked business results. On the separate seeded fixture, the [eight trading workloads](benchmark.json) settled 232 requests with 212 fills, 20 full refunds, 32 recoveries and no timeouts or final backlog. The mean pool cycle debit per settlement matched the [prior seeded run](../../evidence/workload13.json) in each case. Those measurements exclude activity forwarding.

### Discovery, retirement and certified replay

In the [registry exercise](target/discovery.log), 128 active pools shared a catalog with room for 64. The owner had a position at ordinals 1, 64, 65 and 128. [The scenario](discovery.mjs) discovered all four via the registry, queried each owner feed privately, and saw zero records for the second wallet. The final pool retired. The previous activity cursor became stale. The owner closed the position and received **2,997 and 2,996 atoms net**. The resulting history had two deposits, the mint and the close. Replaying the close paid nothing extra.

The [separate audit](target/audit.log) ran on a different Wasm built from these sources **with local fixtures enabled**. The [certified-history rehearsal](../../target/audit-gg67_7d6/target/keep.json) tested controller access and retained a verified prefix across a same-image upgrade. The native replay compared the unresolved 9-record prefix with two receipts, then the 11- and 12-record prefixes with three receipts each. Both audit tests passed. The runner removed the private snapshots after replay. See the [audit scope](../../AUDIT.md) before interpreting this as evidence about settlement.

This suite exercised [fresh build 13](../../target/candidate13/rangeswap.manifest.json) to its [specific KEEP successor](../../target/upgrade1314/rangeswap.manifest.json). The [registry V5 suite](../../REGISTRY14.md) also exercised the other four build 13 origins with populated state. In the [local ledger test](../registry14/owner/evidence.json), recovery of deposit 8 invalidated an older cursor, exposed 100 newly available units and left 198 reserved against withdrawal 7. Acknowledging eight private exports preserved the wallet history. The [fresh build 14](../../target/candidate14/rangeswap.manifest.json) has no local-fixtures route. All runs used local PocketIC. Universal correspondence between the models and implementation remains unresolved. [Release gates](../../IMPLEMENTATION.md#release-blockers) still apply.

## Recheck in this workspace

Use the project’s pinned tools and cached dependencies. Review the [build helper](build_local.py), [archive verification](verify_archive.py), [plan](proof/verification.toml) and [installed scenarios](test) first. The pinned project copy is specific to this workspace. The build helper requires fresh output directories. It temporarily exchanges two local staging directories to preserve the predecessor compiler path, then restores and verifies the earlier tree. The following commands reuse the retained artifacts.

```sh
cd rangeswap/services/owner-activity
export CARGO_NET_OFFLINE=true npm_config_offline=true
export RANGESWAP_POOL_DIR="$(realpath ../../target/candidate14)"
export RANGESWAP_REGISTRY_DIR="$(realpath ../../target/reg13-strict/final/build)"
sha256sum --quiet -c proof/pins.sha256
python3 -I -B verify_archive.py --logs target/build-a663kpx2 | cmp - archive.json
python3 -I -B recheck.py
python3 -I -B controls.py
python3 -I -B prepare_discovery.py
python3 -I -B supplements.py
python3 -I -B regression/verify.py
python3 -I -B benchmark.py | cmp - benchmark.json
(cd cost && sha256sum --quiet -c SHA256SUMS && node compare.mjs | cmp - results.json)
```

To repeat the installed checks, use local `POCKET_IC_BIN` and `TLC_JAR` paths as in the [project setup](../../README.md). Use a new directory for the output.

```sh
cdk-rsx proof doctor
run="$(mktemp -d "$PWD/target/repeat.XXXXXXXX")"
cdk-rsx proof check --offline --out-dir "$run/checked"
python3 -I -B recheck.py "$run/checked"
cdk-rsx test --artifact ../../target/index/catalog-growth-v1/build/catalog.manifest.json \
  --scenario discovery.mjs --output "$run/discovery.json"
```
