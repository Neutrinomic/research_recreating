# Upgrade registered pools in local PocketIC

**One batch preserved a 100-atom withdrawal through two pool upgrades.** An operator could check the reserve but could not submit the owner's retry. Once the registry agreed with the pool and the original permissions were restored, the owner used the old client. The old and new clients verified the same block. The ledger advanced once and the wallet received 98 atoms after a 2-atom fee.

[Orders can now stay open during maintenance](orders/README.md). Two makers kept all 64 resting orders through a registered KEEP. In a separate market the price reached an interior limit before the upgrade. The owner canceled one position after reopening, and the worker closed its sibling at the far tick. A selected or executing order still blocks maintenance.

[Connected pools](connected/README.md) kept nine public fills through a registered KEEP. A paused receiver blocked review. An independent catalog acknowledgement after backup blocked installation. In a separate run the receiver and catalog each caught up to ten rows after reopening. Public acknowledgements left the owner's withdrawal reserved.

[Staged returns](returns/README.md) preserved three payments with unreadable ledger replies, two refused returns, one confirmed payment and a separate withdrawal. The owner resolved all three unknown results with existing ledger blocks after reopening. A foreign ledger version change in a separate run halted installation, even after its fee returned to the original value.

This is the registered upgrade part of [J21](../../../SPEC.md#9-operate-the-service). It runs locally on [registry V5 and five reviewed pool histories](../../REGISTRY14.md). The [earlier coordinator](../upgrades/README.md) still rejects registry-managed pools. The registered path adds no canister methods, controllers or signers. No production authorization or public network is configured.

## What the operator can do

In the [installed scenario](paths.mjs), select a single supported predecessor and KEEP package. A KEEP upgrade retains the pool's existing memory. [Package review](images.mjs) checks the source, upgrade manifest, predecessor reference, Wasm, generated client and constructor. Choosing a fresh build by Wasm hash alone could miss the wrong manifest.

1. Propose a stable batch ID and up to 128 distinct active pools in order. Review each pool ID, creation number, creator, fee tier, tick spacing, ledger pair and controller pair. Compare the registry entry by creation and by pair. Bind each target to its management version and the changing pools to their complete initial observations.
2. Save an unchanged copy of the proposed plan with the test approver. `admit` repeats review and checks the approval. A second batch waits until every original task is resolved. The plan needs one free registry revision per changing target. The operator must keep the original proposal, local journal and sole administrative control through completion.
3. `run` processes pending tasks. A completed or skipped task is immutable. A failed drain on one pool can leave another pool free to proceed. An unconfirmed registration blocks the shared registry revision. A different edit, even the same approval repeated, stops the old plan.
4. Use `operator(directory).batch(id)` and `.task(id,taskId)` to inspect the [read-only view](operator.mjs). Only `ownerMessage` is intended for the owner. The other fields include private operational evidence. A snapshot ID describes the journal entry. Check the live list before relying on a backup.
5. `retry` targets one failed task from that batch. `retryAll` requires that every unfinished task has failed and handles uncertain registration first. Both operations preserve the entire event history. A retry that lacks evidence can stop at the same stage. The coordinator never reissues an ambiguous installation, registration, mode restoration or deletion.

The local API below assumes `ctx`, `images` and `f` come from the disposable fixture, and `directory` is a private directory. The in-memory approval map is a test stand-in. A real operator would need persistent, independently authenticated approvals and protected journal storage.

```js
const approvals = new Map()
const host = local(ctx, images, f)
const open = () => coordinator(directory, host, id => approvals.get(id))
const plan = await open().review('fresh', selection(f, images.source))
approvals.set('fresh', structuredClone(plan))
await open().admit('fresh')
await open().run('fresh')
const batch = operator(directory).batch('fresh')
```

## What counts as recovery

| Last journal stage | Required evidence or next action |
| --- | --- |
| `Admitted` | Original active profile, approved digest, exact revision and unchanged balances. Skip only an explicitly reviewed current or newer version. |
| `Fencing` through `Stopping` | Mode 2 prevents trading. Require an SDK pause with zero physical timer and call callbacks. Separately require zero Takt and Reactor work and unchanged rights after a complete mode round trip. |
| `TakingSnapshot` | A missing result leaves the pool stopped. Never adopt an unrecognized snapshot. |
| `Ready` or `Installing` | Check the original stopped image, exact backup and independent token ledgers before KEEP. After a lost reply only the approved successor on the stopped pool permits a restart. |
| `Starting` or `Verifying` | The successor must remain in mode 2. Pause dispatch again and verify both clients against the frozen inventory before registration. |
| `Confirming` | Read both lookups, management status, active profile and frozen custody. Require the exact new pin at the next revision. Never advance on the original pin. A nonzero registration reply also requires investigation. |
| `Opening` or `Unpausing` | Resume dispatch under mode 2 only after checking the new pin, snapshot and inventory. Verify that the management version stays stable over the next read. |
| `Restoring` through `Removing` | The pool may already be open. Check its current permissions, Rechain history, obligations and independent ledger balances. Remove only the reviewed snapshot after successful restoration. A lost deletion reply requires evidence of absence. |

For a connected pool, keep the original Reactor enrollment. Check the consumer, independent catalog and ledgers while stopped. A changed cursor can halt progress with the original snapshot retained. After reopening, refresh the ownership publication and compare its revision with the pool before relying on it. [Connected recovery](connected/README.md#what-the-operator-must-verify) covers the evidence and limits.

For a pool with [enrolled returns](returns/README.md), include the foreign ledger when rechecking custody. If a stopped pool needs review, tell owners to keep the original request number and check its result after maintenance. The operator cannot resubmit a transfer or pay an owner from the ledger observation.

The journal records the intent before each uncertain call. A fresh client reads the same history on retry. A stale writer lock blocks progress pending operator review. The checksum detects damaged files. It cannot prevent replacement of the journal by a previous valid copy. No automated restore loads an earlier pool balance image over a live ledger.

## Results and coverage

| Initial pool | Registered KEEP | Pool count | Registry revision | Second pass |
| --- | --- | ---: | --- | --- |
| `candidate13` | `upgrade1314` | 2 | 10 → 12 | Both skipped |
| `upgrade1213` | `upgrade121314` | 1 | 15 → 16 | Skipped |
| `upgrade111213` | `upgrade11121314` | 1 | 17 → 18 | Skipped |
| `upgrade10111213` | `upgrade1011121314` | 1 | 19 → 20 | Skipped |
| `upgrade9111213` | `upgrade911121314` | 1 | 21 → 22 | Skipped |

The direct run restored modes 0 and 1, each with two policy changes. The four historical runs started and ended in mode 2 with no mode changes. The longest histories each retained 64 positions, 66 admissions and one operator grant. Separate [interruption tests](interrupt.mjs) covered the following outcomes.

- An unchanged destination approved a second time advanced the registry revision. The coordinator left the pool untouched on both attempts.
- A one-atom transfer to the stopped pool after the backup blocked installation. The original image and snapshot remained intact.
- One run discarded the registration ticket, then withheld replies after reopening the first pool, installing the second and deleting the first snapshot. The final state contained two confirmations and exactly one installation and registration per pool. Both snapshots were gone. Owner settlement still advanced the ledger once.
- A one-atom change after a possible reopen blocked snapshot removal. The operator and owner views warned that trading could already have resumed.

[The observations](observe.mjs) also compare LP state, owner records, access, fees, staging balances, allowances, physical custody and ICRC-3 transfer evidence. The [14 inventory controls](observe.test.mjs) alter or omit a required observation and check the reason for refusal.

## Relationship to ICPSwap

This supplements the [original method inventory](../../../PARITY.md) without reclassifying the upstream actors.

| Original operation | Local equivalent and remaining limits |
| --- | --- |
| `setUpgradePoolList` and its validator | [Review](plan.mjs) and [admission](coordinator.mjs) bind the ordered batch and its members. One operator process uses an approved plan. There is no separate validator canister or autonomous factory queue. The original list permits 1,000 targets. V5 has 128 generations. |
| Pending list, current task, history and failure queries | The [operator view](operator.mjs) reports pending, active or interrupted, failed, finished and skipped tasks with attempts, warnings and blockers. Journal history stays available for inspection. Destructive history-clearing calls are omitted. |
| `retryAllFailedUpgrades` | The original batch can retry its failed tasks while idle. Recovery preserves unresolved effects for investigation. |
| Pool backup, readiness and cleanup | The local controller takes a management snapshot after fencing. Identity, timestamp and size are checked against the live list. Snapshot contents and recovery from an independently held backup remain unverified. |

## Local maintenance costs

Across [twelve separate PocketIC installations](measure/README.md), checking two public activity services added 101,144,222 cycles per successful upgrade (0.452%). Preserving six return records and verifying three ledgers added 150,381,606 cycles (0.672%) in the withdrawal-only fixture. The two comparisons use different pool workloads. Setup and owner transactions fall outside both measurements.

A [separate owner-authorized recovery](returns/README.md#recovering-the-two-refused-returns) confirmed the two previously refused slots from later ledger memos. It ran outside the 21 scenarios below.

## Recheck locally

The [initial design](DESIGN.md) and [four models](proof/README.md) came first. The [order extension](orders/DESIGN.md) and [connected delivery extension](connected/DESIGN.md) each add two separately checked models. The [staged return design](returns/DESIGN.md) adds a ninth model. The complete [application report](target/batch-9yvstbef/checks/report.json) records the model checks, deliberate faults and application commands. The [compact results](evidence.json) link the 21 installed scenarios to their observed registry revisions, confirmed tasks and interruption points. The report's general implementation claim remains unresolved.

- The [order models](orders/proof/README.md), [delivery models](connected/proof/README.md) and [return model](returns/proof/README.md) extend the four maintenance models. TLC explored 15,159 distinct states across nine separate projections. It reached 91 requested witnesses and detected all 96 deliberate faults. [Z3](Revisions.smt2) checked the revision arithmetic separately.
- The 91 native tests include recovery slot coverage, staging balances, ledger block matching, the complete 1,000-record diagnostic window, dispatch and mode changes during inventory, all 768 mode and counter inputs, 128 targets with exactly enough revisions, insufficient room, delayed registration, absent callback evidence, journal write errors, writer exclusion and operator messages. These are bounded or simulated checks.
- PocketIC runs exercised one or two active pools per batch. Only the direct path included an outstanding withdrawal. The pressure case for 128 targets checks planning and arithmetic. No installed 128-pool upgrade or production throughput is claimed.

Use the prepared checkout with the same offline Node 24 modules, Python 3.11 or later, Java 21, Z3, RSX CLI 0.1.5, TLC and PocketIC. Review [the plan generator](run.py), [the dependency pins](dependencies.sha256) and the scripts in its expanded plan first. Output goes to a new directory. Temporary input copies are siblings of this directory so dependencies resolve to the original reviewed files.

```sh
cd rangeswap/services/upgrade14
export CARGO_NET_OFFLINE=true npm_config_offline=true
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
python3 -IB run.py --print-plan
python3 -IB audit.py
python3 -IB orders/models.py
python3 -IB connected/models.py
python3 -IB returns/models.py
python3 -IB run.py
```

Run `bash recheck.sh` to [check the retained results](recheck.sh) and altered copies in one pass. The commands below show the separate checks and the broader journey replay. To check a new run, replace the directory with the one printed by `run.py` and omit the comparison against the archived report digest.

```sh
set -euo pipefail
out=target/batch-9yvstbef
python3 -IB verify.py "$out" | cmp - evidence.json
python3 -IB test_verify.py "$out"
bash ../journeys14/recheck.sh --full
```

The [evidence checker](verify.py), [order verifier](orders/results.py), [connected verifier](connected/results.py) and [returns verifier](returns/results.py) independently check the plan, input hashes, model results, claims, native counts, installed receipts and scenario details. [Negative controls](test_verify.py) change copies of the output. The original report paths can refer to a removed staging directory. The checker uses the reviewed source files and the retained hashes.

## Boundaries for release

This workflow assumes a trusted operator, exclusive administration and a quiet market. A registry read, an independent ledger read and a management call cannot be atomic across services. Transfers by third parties can hold progress. A late change after a final check remains possible. An expired or revoked external approval can prevent completion. An unsupported or unobservable outcome stays unresolved. The local approval function is synchronous and must return the original unchanged terms for any action.

An inconclusive first run of the combined suite identified an incomplete ledger test double after the stopped-pool check was introduced. The corrected test now verifies the rejected ICRC-3 amount itself. An independent review also prompted an explicit check for physical SDK callbacks before stopping or registering, including on resume. The linked report includes both corrections. The [previous 62-check rehearsal](target/batch-6gtdlq9u/checks/report.json) is preserved with its inputs in [the previous source snapshot](target/registered-base/SHA256SUMS). Run `python3 -IB orders/check_previous.py` for its separate replay.

The registry profile confirms the installed digest and management version. The five release pairs are pinned. A future release number for an unknown digest would come from the approved proposal. Only the current build was skipped in installed tests. Maintenance checks use governance, membership, controller and revision evidence. A flag that permits new sales is separate from maintenance authority.

The [previous 90-check run](target/batch-9iyupidq/checks/report.json) and its [reviewed sources](target/registered-orders/SHA256SUMS) remain available. Run `python3 -IB connected/check_previous.py` to recheck both earlier runs. During integration, scheduled work changed the pool version during two inventory reads. The coordinator now reads the live profile before and after each restoration check. It requires a stable version. Two native tests change only that version and require the backup to survive until a fresh check succeeds.

The [119-check rehearsal](target/batch-v96bs5zf/checks/report.json) has a separate [source snapshot](target/registered-connected/SHA256SUMS). Its verifier performed 128 altered-copy checks, including 26 repeated changes. The current top-level verifier removes those repetitions, checks for duplicate mutations and tests the new recovery evidence. Run `python3 -IB returns/check_previous.py` to recheck all three preceding reports.

The inventory supports the enumerated local principals and default wallets, with unarchived ICRC-3 history, ICRC-2 deposits, staged and allowance-funded swaps and ordinary payment obligations limited to refused withdrawals. It includes resting orders with observable placement history. The direct path also covers one enrolled receiver and catalog with up to 1,000 Rechain records, including mode changes. The separate recovery run covers two owners and three ledgers with one recorded request per key. It excludes selected or executing orders, arbitrary peer configurations, mixed return and delivery workloads, unresolved transfers without matching evidence and arbitrary role histories. Each new kind of state needs its own observation and rehearsal. The [release blockers](../../IMPLEMENTATION.md#release-blockers) still apply. No pricing, capacity, security certification or live custody guarantee follows from these results.
