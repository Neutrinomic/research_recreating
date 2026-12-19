# RangeSwap build 9 review and local release evidence

**Decision for real funds — keep deployment blocked.** Three Antigravity Neon reviewers at maximum effort examined custody, usability and operations after the [Fable comparison](REVIEW-RESULTS.md). Their comments were hypotheses. The evidence below separates installed behavior, model assumptions and items still open. The [22 journeys](../SPEC.md) and [declaration inventory](../PARITY.md) define the scope.

The [method inventory](../PARITY.md) covers 263 upstream declarations. Local tests demonstrate core behavior for 110 and partial or alternative behavior for 111. Sixteen contracts intentionally differ and 26 remain open. The inventory includes historical images. The [later registry checks](evidence/guarded9.json) below are separate and do not increase those totals.

## What changed for users

| Journey | Observed problem | Response and evidence |
|---|---|---|
| J1, J10–J14, J22 | A newly issued pool with the same pair and fee could hide an old position or redirect a saved job. | The [LP client](services/liquidity-client/README.md) binds saved jobs to the original creation and supports historical exits. [Reusing a key](target/joined-current9-replacement-scenario.json) left the new pool's history unchanged when the old owner closed. New orders and deposits still require an eligible active pool. |
| J2, J5, J13–J17 | Several recovery and creator operations lacked readable signing terms. | [Pool consent](target/e9-consent-recovery.json) covers a refused fee, both kinds of staging return, net and dust, ranges and order triggers. [Creator verification](services/creator/candidate9/evidence.json) checked both displays and the signed bytes of twelve submissions across six methods. The [catalog](services/index/CONSENT.md) previews preferences. No ICRC-28 delegation. Creation still lets registry policy choose the final canister and code. |
| J3, J8 | An unfunded request could consume lifetime storage. A lost approval or staging response could prompt another payment. | [Admission](src/admission.rs) reads the staged balance or wallet balance and allowance, then rechecks the owner sequence, epoch, eligibility and overlapping returns before admission. [36 unfunded attempts](target/c9-continuity.json) created no account, operation or history row. The [opt-in SQLite journal](test/wallet/funding.mjs) records intent before calling the ledger. [Lost replies at block zero](target/e9-wallet-funding.json) required evidence before resolving. Coverage can change before transfer and never creates credit. |
| J4, J11, J17 | A fee change could leave an exit dependent on another ledger or controller. | The [single-asset wallet](test/wallet/README.md#withdraw-while-the-second-ledger-is-unavailable) reviews a refresh and withdrawal separately, checks both cached fee fields and reads only the selected ledger. [A retired pool](target/c9-single-exit.json) paid once while its peer ledger was stopped and the submission reply was lost. [Refunds](target/c9-refunds.json) and LP exits offer a return to credit after a definitive fee refusal. |
| J5, J17–J18 | Real ledgers lack the fixture's memo lookup. Staging and book work have different records. | Use [indexed recovery](test/wallet/recovery.mjs). The [normal-image test](target/c9-wallet-recovery.json) checked delegated archives for ordinary and retired-pool returns. The [certified client test](target/e9-receipts-b.json) recovered block 5, credited 100 once and kept an unrelated 198 reserved. Controllers can supply evidence through `assist_reconcile_at`. Only the original transfer can match. Check [both journals](AUDIT.md#scope-of-the-chain). |
| J6, J13–J14 | Quote eligibility varied by mode. A fee or permission change could count as an order execution failure. | Quote routes share the eligibility check. The wallet already rejected zero-output quotes. A new [regression](test/wallet/wallet.test.mjs) includes explicit zero minimum. The [order driver](target/c9-order-refresh.json) revokes stale tickets and re-evaluates eligibility without counting unrelated policy changes as worker failures. A genuine failure still consumes a retry. |
| J10–J11 | Repeated position IDs could inflate a displayed fee total. | The [installed batch query](target/c9-income-b.json) counted each position once. Two positions earned 8 atoms each. The 64-ID limit, missing positions, closed positions and two automatic payouts of 3,044 atoms each were checked. |
| J15–J16 | A creator needed raw registry calls to issue, activate and return an entitlement. The creator exception persisted indefinitely. | The [creator client](services/creator/README.md) checks identity, price and receipt, then requires explicit confirmation per write. Initial seeding ends at the first mode transition. [Observed permissions](target/c9-continuity.json) distinguish the original creator from an explicitly assigned and later revoked role. |

## Operations and authority

- **Payment finality.** The committed pool decision reserves each promised payout immediately. Dust remains available. A decoded authoritative refusal or the pinned SDK's clean rejection for that sole dispatch can establish no effect. A duplicate, trap, malformed reply, timeout, later refusal or missing block cannot close an earlier uncertain attempt. [IC call semantics](https://docs.internetcomputer.org/guides/canister-calls/inter-canister-calls/) and [dispatch code](src/ledger.rs) govern this distinction. The [official ledger rehearsal](target/e9-official-b.json) kept the stopped-ledger payment unresolved even after receiving a valid older block with the same destination and amount.
- **Monitoring.** Check [operator limits](services/operations/README.md) at the same version as health, including mode, worker, fee, role, position, tick and return capacity, plus actual forwarding backlog. Page the separate return journal to its final cursor. The [lifecycle check](services/lifecycle/README.md) binds a backup, retirement inventory and advisory reserve to the original pool. The [pressure run](target/c9-payout-pressure.json) demonstrated that freeing one payout slot allowed two other reservations to progress. A blocked transfer can still occupy a slot indefinitely.
- **Governance.** The [direct pause client](services/operations/emergency/README.md) checks enrollment, module, authority and creation. A direct authorized pause succeeded once during trading despite a dropped response. The previous registry let a delegated administrator lift that pause. [The updated registry](target/final9-emergency.json) requires governance or a current controller for every mode change. Delegates can preview ordinary transitions and still control order availability. The controller must keep monitoring because a different authorized controller can change policy.
- **Revenue.** Binding a receiver reserves the pool account it needs. Collection can continue beyond ordinary admission saturation subject to hard limits, and retirement removes the ordinary time delay. The [receiver checks](target/fees/joined9/report.json) include 22 native tests. [Integrated evidence](target/fees/joined9-integrated.json) covers an empty pool funded by an LP, a trade, 11 protocol atoms and 9 delivered after fee. It also checks refusing an oversized route import without dropping a known retired pool. The [receiver upgrade](target/fees/joined9-evolution.json) recovered the pending debit once.
- **History and upgrades.** An SDK callback guard already applies to raw inter-canister calls. We retained the guard. The independent recovery journal still lacks a separate certified Rechain stream. The [private history check](target/audit9.log) replayed 9, 11 and 12 records across the unsettled and settled snapshots. Clearing, sweeping liabilities to the treasury and recycling a retired pool remain disabled.

## Governed market rehearsal

The [six-canister test](services/upgrades/market-keep.mjs) used the original candidate 8, registry `37c2d3a5`, catalog `99cd7eae`, receiver `19b93cba` and two local ICRC fixtures. The [installed run](target/final9-market-retired.json) and [amount log](target/final9-market-retired.log) cover one uninterrupted sequence.

1. An LP funded an empty market. A 20,000-atom credit trade produced a single indexed fill. The timed receiver collected 11 gross and received 9 net.
2. The standalone batch coordinator refused the registered pool. A separate local governance procedure fenced the business mode and dispatch, checked pending work, stopped the pool and took a management snapshot. It installed the exact supported successor and checked both generated clients, 22 original history records, both vaults and the live position.
3. Before the new digest was recorded the registry refused retirement. After verified recording, replay failed without a second change. Governance selected exit mode and retired the same creation. The catalog advanced its observation time without counting the fill twice.
4. The old client closed the position and the new client replayed it. The two payouts were 49,939 and 10,099 gross. Withdrawing the remaining 19,900 credit also paid once. All owner reservations cleared, the catalog showed no live positions, and the final 35 records retained the initial prefix. The vaults retained 2 and 1 atoms of inventory. Clearance stayed disabled.

An initial check incorrectly expected an unchanged catalog timestamp after re-ingestion. The final assertion requires time to advance and every financial total to remain unchanged. This test covers a specific local procedure. It does not enable automatic upgrades of registered pools or establish safe restoration from the snapshot.

The [registry plan](target/registry/guarded9-main/report.json) passed 48 checks, including 12 models, 26 deliberate faults, [33 native tests](target/registry/guarded9-main/native.log), one build and eight installed scenarios. The [archive](target/registry/guarded9-main-archive.json) matched 633 inputs, 88 proof inputs and 19 outputs. [KEEP from the earlier registry](target/registry/guarded9-main-mode-keep.json) retained the old delegated receipt while rejecting new mode changes from that role. A [removed controller](target/registry/guarded9-main-controller-race.json) lost authority after reservation and the unsent step released its lock. [Changing and restoring controllers](target/registry/guarded9-main-rotation-drift89.json) still prevented verification of the new pool digest.

The same registry passed [creator consent](target/final9-creator.json), [funding](target/final9-scenario.json), [position management](target/final9-positions-scenario.json), [old-pool exit after replacement](target/final9-replacement-scenario.json), [discovery](target/final9-discovery.json), [preference consent](target/final9-consent.json) and [route exhaustion](target/final9-overflow.json). Both [fresh candidate 9](target/final9-market.json) and [fresh successor 9](target/final9-market89.json) passed with all six canisters. The [release inspector](services/release-status/README.md) verified local package parts, installed code and controller evidence on the [earlier](services/release-status/target/release9.json) and [updated](services/release-status/target/guarded9-main.json) registries. It does not download the active Wasm or change permissions.

The original receiver manifest binds the older registry test loader, so checking it against the current source correctly reported a mismatch. The [rebuilt receiver](target/fees/guarded9/report.json) changed only that one helper among 371 inputs and produced byte-identical Wasm. Its 20 checks passed, including 22 native tests. [Upgrading with an unsettled payment](target/fees/guarded9-evolution.json) recovered the original receipt once. The [full retirement repeat](target/final9-retirement-repeat.json) matched all amounts and history counts. The verifier checks these additional results separately.

Recheck the [18 reports](evidence/guarded9.json) from the application directory. The [scenario preparation](tools/guarded_journeys.py) checks historical files, substitutes only the reviewed registry and loader inputs and updates the expected emergency permission check in local test copies. The [verifier](tools/verify_guarded.py) checks the stored inputs, reports, image hashes and recorded results. The digest below covers the selected evidence on this host. It is not a signature or independent attestation.

```sh
set -euo pipefail
python3 -I -B tools/guarded_journeys.py
printf '%s  %s\n' c6435f809c25bb67e5068aa0dbffb6aa6f5cbbce036d78a7cc1bcaab8818141c evidence/guarded9.json | sha256sum --check
python3 -I -B tools/verify_guarded.py | cmp evidence/guarded9.json -
```

## Upgrade result

| Prepared image | Use | Supported evidence |
|---|---|---|
| [Candidate 9](target/candidate9/rangeswap.manifest.json) · `b4104e86` | Fresh, unseeded local installations | [Rejected as a successor to candidate 8](services/upgrades/target/frozen89/rollback89.json). Old code, dispatch pause, both vaults and the order survived. |
| [Successor 9](target/upgrade89/rangeswap.manifest.json) · `e0a9d690` | Local KEEP from candidate 8 · `0fc2f50b` | [Successful populated rehearsal](target/release89.json) with two LP positions, open order, 20 original Rechain blocks, both generated clients and one new withdrawal paid once. |
| [Expanded 9](target/expanded9/rangeswap.manifest.json) · `82d5a4e2` | Explicitly seeded simulator | [Successful KEEP](target/keep9.json), [expected rollback](target/reject9b.json) and [certified replay](target/replay9.json). Never use fixture setup for a live market. |

The supported successor was compiled at the original absolute source and target paths with `--upgrade-from`. Original files and output directories were preserved. All 58 application inputs matched the fresh candidate 9. The [archive checker](tools/verify_successor.py) validated 1,130 inputs for the successor, 19 outputs per image, both upgrade outcomes and 14 fresh installs on the successor itself. [Reproduction and limitations](services/upgrades/FROZEN.md) include why direct source verification needs the matching tree. The older expanded6 to candidate8 transition remains blocked. Never generalize the successful pair to a different digest.

## Checked scope

| Check | Result and boundary |
|---|---|
| [Native pool](target/unit9.log), [separate gated replay](target/audit9.log), [wallet and budget](target/wallet-ops9b.log) | 80 enabled pool tests passed. The history test ignored in a normal run passed against the captured history. Both [ordinary](target/clippy9-default.log) and [fixture](target/clippy9.log) Clippy checks passed. All 41 selected Node tests passed. |
| [Integrated local plan](target/implementation-uzos9hsb/target/complete/report.json) | 48 checks, including 14 finite models, 14 fault controls and 18 installed scenarios on its own fixture build. |
| [Funding and payout](target/qualification-pjy1o5ub/target/qualified/report.json) and [position exits](target/exit-qualification-lkdtfxlg/target/qualified/report.json) | Five separately qualified claims over seven finite workflow paths. On the exact expanded 9 image, [14 checkpoints](target/exit-proof/exact-c_t19t4o/results.json) matched. [Seven altered traces](target/exit-proof/negative-m_x47bgs/results.json) each failed to match. |
| Additional design models | [Admission and dispatch](target/guard9/report.json) covered 137 states, [continuity and controller evidence](target/continuity9b/report.json) 286, [limits](target/limits9b/report.json) 186 and [single-asset consent](target/oneAsset9/report.json) 40. These counts belong to separate finite models. |
| [Registry](target/registry/main9/report.json) and [catalog](target/index/consent/report.json) | 43 and 23 checks on those earlier versions. The 48-check registry plan above supersedes the former for mode authorization. The catalog also passed [populated KEEP](target/index/consent-upgrade.json), [V1 migration](target/index/consent-v1-migrate.json) and [downgrade rejection](target/index/consent-v1-rollback.json). Some direct catalog fixtures use expanded8. |
| [Original design](DESIGN.md) and [integer arithmetic](ARITHMETIC.md) | The design models, Z3 obligations, integer oracles and installed examples have different scopes. An invariant for an abstract ledger cannot establish a real ledger's non-execution. |

Early tests expected an unfunded request to create a refusal record. They now require unchanged pool history and owner state on preflight failure while retaining the legacy expectations on older images. A rollback assertion also needed its ledger fixture handle. The retained reruns passed. These checks cover local PocketIC, specific inputs and fault models. RSX reports universal implementation correspondence as unresolved.

## Measured cost

[Comparison chart](evidence/comparison9.html) · [Paired cases](evidence/paired-build9.json) · [Seeded workload](evidence/build9-workload.json) · [Instruction profiles](target/compare-profile9.html) · [Reproduction](evidence/COMPARISON.md)

| Median across three paired runs | ICPSwap | RangeSwap 8 | RangeSwap 9 |
|---|---:|---:|---:|
| Open an already funded range, million pool cycles | 90.55 | 32.17 | 32.18 |
| Swap available credit, million pool cycles | 227.78 | 27.17 | 27.23 |
| Pull, swap and pay out, million pool cycles | 344.00 | 99.43 | 113.94 |
| Final Wasm heap, MiB | 9.69 | 30.06 | 30.06 |
| Estimated idle cost, billion cycles per day | 1.172 | 1.751 | 1.755 |

Each pair used freshly installed pools and separate identical fixture ledgers. Every route had 32 alternating swaps. Gross outputs and final custody, price and liquidity matched. On this workload build 9 used 88.0% fewer pool cycles per credit swap and 66.9% fewer per wallet swap than the compiled upstream pool. Its idle estimate was 49.7% higher. These observations exclude ledger, fleet and deployment costs.

The new coverage checks increased wallet swap cost by 14.6% over build 8. We kept both reads because they prevent obvious unfunded requests from consuming persistent admission slots. In one matching seeded profile the replicated execution count increased from 12 to 14 and replicated instructions increased from 15,329,054 to 17,121,168. Query instructions stayed at 1,346,060 across three queries. A truncated capture was discarded and repeated with a larger memory budget. The viewer uses complete summary exports.

For activity reporting, the [single](target/e9-forwarding.json) and [batched](target/e9-forwarding-batch.json) cases each acknowledged 96 fills, including 64 warmups. The four-fill method reduced combined incremental pool and receiver cost from 138.58 to 34.87 million cycles per measured trade, a 74.8% reduction. Check the [peer capability](verification/forwarding/README.md) first. This redacted stream covers swaps only.

| Expanded 9 case | Settled | p50 ms | p95 ms | Settled per second | Million pool cycles per operation |
|---|---:|---:|---:|---:|---:|
| Single wallet | 32 | 55.3 | 86.0 | 16.8 | 111.50 |
| Single wallet after 64 warmups | 32 | 51.3 | 109.6 | 16.6 | 114.82 |
| Two concurrent wallets | 32 | 55.5 | 68.0 | 33.2 | 78.86 |
| Eight concurrent wallets | 32 | 132.0 | 153.3 | 55.2 | 56.57 |
| Delayed payout | 32 | 283.3 | 468.9 | 3.3 | 111.50 |
| Lost payout reply and recovery | 32 | 277.6 | 321.1 | 3.5 | 156.91 |
| Partial fills | 20 | 45.2 | 101.2 | 18.8 | 121.58 |
| Full-only refunds | 20 | 40.9 | 45.8 | 24.3 | 110.42 |

All 232 submitted requests settled with zero unexpected timeouts, admission refusals or terminal backlog. The partial case crossed 40 initialized boundaries. The shared host had other builds running. Measure repeatability under steady load, many initialized ranges, long histories and delayed ledger archives before selecting a throughput target.

## Work that still blocks release

The [release checklist](IMPLEMENTATION.md#release-blockers) covers bounded storage, role and worker limits, external signer trust, independent review, restoration and production capacity. Unknown transfers without a verifiable outcome can still hold funds and block maintenance. Searching a partial archive or waiting out a deduplication window cannot establish absence. No automatic release on missing evidence was added. The original backend has no browser UI in scope. These headless helpers need a trusted wallet integration. There is no live deployment or public security certification.
