# RangeSwap build 11

**Use disposable PocketIC installations only.** This release expands the position book, protects the terms of a withdrawal through admission and checks both sides of the registry's entitlement records during migration. The [journey map](IMPLEMENTATION.md#journey-coverage) and [method inventory](../PARITY.md) distinguish exercised behavior from remaining compatibility work. All measurements and upgrades here are local. No mainnet testing is in scope.

## Readiness decision

Continue local testing. The [inventory](../PARITY.md) accounts for all 263 upstream public methods across 22 journeys. Of these, 111 have a local exercise of the core behavior, 127 have partial coverage, 19 have deliberately changed contracts and 6 have no demonstrated equivalent. The 679 passing PocketIC reports include repeats and expected refusals across multiple builds. They should not be read as 679 different end-to-end journeys or a single release qualification.

The immediate constraints for a user are finite retry budgets, evidence needed to resolve uncertain transfers, missing legacy ledger support and the absence of a deployed wallet. Operators must also handle smaller catalog capacity than registry capacity, preserve the original pool for retirement claims and keep verified backups. The [journey checklist](../PARITY.md#release-work-by-journey) records the remaining work for each journey.

## What changed for owners

- **Traders** can withdraw through [the guarded client](services/guarded-exit/README.md). Inspect the original pool, selected ledger, gross, fee, net, default account, available balance, reservations, pending funding, capacity mode, policy epoch and remaining attempts. The update checks the reviewed state and reserves the money in the same commit. A stale review returns `stale_exit_terms` without using the number. Review again. For a lost response, look up the original operation before deciding what to do. A submitted request replays on its original economic terms even if the balance has since changed. Older interfaces cannot enforce this full review.
- **Liquidity providers** can open, add, claim, reduce, approve, transfer, place orders and cancel through the [LP client](services/liquidity-client/README.md). The [indexed book](src/positions/indexed.rs) separates live IDs from history. Closing a range frees capacity without reusing the historical position ID. `liquidity_capacity` reports position, tick and order limits. Even a failed minimum after wallet funding reserves a refund immediately. A gross amount at or below the outgoing fee remains available credit.
- **Creators** can use one [indexed client](services/creator/growth/README.md) to review both old and new registries. It reads a caller-scoped summary and checks the journal revision. On the indexed version the issuance review takes eight queries regardless of history length. A failed capacity read stops approval. Returning an unused right restores its original purchase price.
- **Retiring owners** can use [indexed refunds](services/refunds/indexed/README.md) to verify a controller's inventory against their own wallet, review both assets independently and resume a saved request after interruption. The [installed exercise](services/refunds/indexed/target/checked/candidate11.json) included 81 live positions, a stale guard, a delayed receipt and two atoms of retained dust. The 1,089,632-item stream was generated to exercise the reader under a 38 MiB heap limit. Clearance and controller sweeps remain closed.

## Upgrade paths

Use each exact artifact in its own row. The same Rust sources built under a different compiler path can produce a different upgrade policy. An older client can still submit through the old contract. Keep both versions' clients and receipts for verification.

| Installed pool | Local successor | Evidence |
|---|---|---|
| Empty canister | [candidate11](target/candidate11/rangeswap.manifest.json) | Unseeded, 91 Wire methods, with all 89 prior contracts preserved |
| [candidate10](target/candidate10/rangeswap.manifest.json) | [upgrade1011](target/upgrade1011/rangeswap.manifest.json) | [Populated KEEP](target/indexed-keep1011.json) and [refused unfenced upgrade](target/indexed-rollback1011.json) |
| [candidate9](target/candidate9/rangeswap.manifest.json) | First [upgrade910](target/upgrade910/rangeswap.manifest.json), then [upgrade911](target/upgrade911/rangeswap.manifest.json) | [Two transitions](target/continued-indexed-keep911.json), [retained orders](target/indexed-keep911.json) and [rollback](target/indexed-rollback911.json) |

Both indexed transitions preserved a book with 64 positions, 128 ticks and a resting order. The old client then admitted position 65. In the [full replay](services/indexed-audit/README.md), the auditor verified all 32,858 certified records in 4,108 pages. Replaying from genesis reproduced 32,815 settled requests, 32 owners, 65 positions and 13 paid receipts. It checked the earlier tips at 32,776 and 32,819 records and rejected all 47 modified heights and 34 attempted changes to the earlier admission rule. The test read selected owner views and reconstructed all the indexed state. This is one history.

The [joined exercise](target/market-indexed-strict11.log) started with a registered, unseeded build 10 pool, the [strict registry](target/reg11-strict/release/build/registry.manifest.json), [catalog](target/index/catalog-growth-v1/build/catalog.manifest.json) and [fee receiver](target/fees/guarded9/build/fees.manifest.json). After the upgrade, retirement and LP close, the two gross payout amounts were 49,939 and 10,099 atoms. The owner separately redeemed 19,900 atoms of trading credit. An altered review was refused, and a replay through the original client caused no additional payment. The inventory kept two atoms of token 0 and one of token 1. The receiver got nine atoms. See the [18 joined reports](evidence/market11.json), including repetitions with two earlier registries.

### Registry migration

Use the [build 11 V1 registry](services/registry/BUILD11.md) as the predecessor of the [strict V2 image](target/reg11-strict/release/build/registry.manifest.json). The [first V2 image](services/registry/GROWTH.md) serves as a historical comparison. Only the strict converter requires a matching disposition for every non-ready issuance. A held right must link to exactly one pending activation. A spent right needs one completed activation and a returned right needs one completed return. Earlier refused creations and existing-pool responses leave the right available. The [two-way check](services/registry/src/book/upgrade.rs) runs before the state becomes active. This does not repair previously migrated state.

The [populated move](target/reg11-strict/release/keep-v1.json) preserved 130 receipts, 32 wallets, one paid but unresolved withdrawal, active and queued pools, treasury and control history. Both client generations remained usable. The [capacity rehearsal](target/reg11-strict/release/scale.log) filled 32,768 ordinary admissions with 1,024 funded owners and 1,024 concurrent rights. It retained the state through KEEP, returned every right, paid all 1,024 wallets and resolved a lost reply. Final counts were 34,819 admissions and 36,880 records. Native tests reached the 37,888-row limit. A [supplemental native exercise](target/registry-growth/integrated/slots/verify.py) separately covered all 128 pool generations.

The [first full run](target/reg11-strict/release/gate/report.json) stopped when a verifier file appeared under the registry during compilation. The verifier now lives under the parent project's tools. The [repeat](target/reg11-strict/release/gate2/report.json) passed 79 checks including 46 native tests and 16 installed scenarios. Its fresh image differs from the upgrade image. The [archive verifier](evidence/registry11.json) matched all 138 proof inputs against both images and checked 18 additional installations and upgrades of the exact successor. The two missing-link and duplicate-link controls failed on the earlier converter and passed after the repair. Four refused terminal withdrawals preserve the backed balance, but there is no fifth attempt. The service must migrate before exhausting that allowance.

## Capacity and cost

The [capacity rule](src/book/capacity.rs) protects unresolved work before a new admission. The first 32,768 accepted requests use the original prefix rule. One request may generate several journal entries. Build 10 admissions replay under their original limits. New extended admissions use a distinct rule, with up to 10,000 closes and 16 full-credit withdrawal requests per owner across the two assets. A continued admission budgets 30 records each for the proposed operation and every pending operation. The remaining protected budget is 2,304,961 records, comprising 1,087,457 background records, 300,000 for closes and 917,504 for withdrawals. The [Z3 check](verification/lp_capacity/Expanded.smt2) includes controls that deliberately reduce this protection.

| Dimension | Local evidence | Constraint |
|---|---|---|
| Ordinary pool admissions | [32,815 settled on a migrated pool](services/indexed-audit/target/run-7mz2z7g9/replay.json) | Up to 1,000,000 ordinary rows. Four million journal records, 4,096 owners and individual number limits can stop entry sooner |
| Positions and ticks | [10,000 live positions and 20,000 initialized ticks](target/c11-lp-growth.log) | 64 active orders. The next order and the next position were refused independently |
| Edge traversal | [Funded refusal, replay, successful reversal and full readback](target/c11-lp-sweep.log) | The successful reversal used about 1.93 billion pool cycles. The installed readback included 80 bitmap words |
| Catalog | [3,064,384 synthetic fills](services/index/GROWTH.md) across 64 pools | 32,768 reserved per pool and 967,232 shared. The registry permits more pools than this catalog |
| Exit attempts | Eight per owner per asset in a pool and four per creator wallet in the registry | Terminal attempts can run out after decoded refusals. An ambiguous transfer remains reserved until resolved |

The [interactive comparison](evidence/comparison11.html) uses the [same pair of ledger fixtures and matching economic results](evidence/paired-build11.json). Each route had three runs of 32 alternating swaps. Median pool cost per credit swap was 27.16 million cycles here and 227.78 million upstream. A wallet swap cost 115.41 million here and 344.00 million upstream. These figures exclude work billed to other canisters.

[Four quiet days](evidence/idle11.json) after 64 trades cost 7.069 billion pool cycles here and 6.625 billion upstream. RangeSwap started with a lower first-day charge. The upstream jobs stopped after inactivity, and RangeSwap's larger idle footprint dominated by day four. The [Wasm32 experiment](target/idle11/README.md) kept the same 481-page starting heap and lowered the static idle charge by only 0.38%. Upgrade preflight rejected the target change. The release retains Wasm64.

## What was verified

- The [pool image check](evidence/indexed11.json) ties 68 PocketIC reports and four plans to pinned inputs, archived source and exact release pairs. Each of three unseeded builds passed the same 19 fresh-install scenarios. The [seven Takt workflow checks](target/qualified-exit11/report.json) across [two plans](target/qualified11/report.json) match particular finite paths. The implementation correspondence claim remains unresolved.
- The [registered ledger suites](services/receipts/registered/README.md) exercised the installed strict registry and two local DFINITY ledger modules. The creation fee used a separate ledger fixture. [Earlier isolated tests](services/receipts/build11/README.md) used a simulated registry principal. The unseeded pool started with empty vaults. Recovery from an archived block credited 100 atoms once while an unrelated 198 remained reserved. Tests that require the fixture-only setup ran separately.
- The [workload](evidence/workload11.json) used a distinct seeded image. All 232 submissions settled, with 212 fills, 20 full refunds, 32 recoveries and no end backlog. In 32 single-wallet samples, the recorded median settlement time was 45.486 ms and p95 was 59.001 ms. Timings are saved summaries. Raw latency events were unavailable for recomputation.
- [Release image storage](services/release-images/EVIDENCE.md) exercised 792 native transitions, 25 installed steps and 59 induction obligations on one image. [Governance reviews](services/governance-review/README.md) are read-only. [Backup retention](services/backup/retention/README.md) hides reviewed redundant entries while preserving the encrypted originals.

### Local evidence checks

Run from `rangeswap/` with the retained target directories. Inspect the scripts and local bindings first. The exact reports and archives are needed for these comparisons. Rebuilding in a new directory creates new evidence.

```sh
set -eu
python3 -I -B tools/verify_indexed.py | cmp - evidence/indexed11.json
python3 -I -B tools/verify_market11.py | cmp - evidence/market11.json
RANGESWAP_INDEXED_EVIDENCE="$PWD/services/indexed-audit/target/run-7mz2z7g9" python3 -I -B services/indexed-audit/attest.py
python3 -I -B services/registry/tools/qualify_growth.py --historical | cmp - target/registry-growth/integrated/historical.json
python3 -I -B tools/qualify_registry11.py | cmp - evidence/registry11.json
node services/receipts/build11/verify.mjs | cmp - services/receipts/build11/bindings.json
node services/receipts/registered/verify.mjs | cmp - services/receipts/registered/bindings.json
python3 -I -B tools/workload11.py --check
(cd target/idle11 && python3 -I -B check.py | cmp - ../../evidence/idle11.json)
```

For the complete method review, run the [inventory checker](../tools/inventory.py) against the original local checkout at commit `5975bb2b3467c08d3e6efff057cc0582ca0342f8` using `--check --self-test --verify-evidence`. Its [generated report](../PARITY.md) includes the pins, expected refusals and limitations by image.

The [release blockers](IMPLEMENTATION.md#release-blockers) still apply. The adapter assumes trustworthy host identity, descriptors and durable journals. A finite path cannot establish universal equivalence, perpetual exit capacity or deployment safety. Six upstream management methods have no equivalent. They involve changing trusted origins, changing controllers or administering a separate installer fleet. The local service retains its fixed controller and custody rules.
