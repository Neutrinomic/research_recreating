# Build 12 local recovery and upgrade guide

**PocketIC only.** An owner who exhausted every protected withdrawal attempt on build 11 could still have a backed balance and no usable request number. This build provides a separate, owner-approved withdrawal after definitive refusal. Uncertain delivery still locks the gross until the original payment is resolved. No real funds or live network were used.

## Owner recovery

Start with the original pool or registry, the original caller and the ordered ledger IDs. Keep this identity even if the registry has retired the pool and assigned the pair to another canister. Use the existing [guarded pool withdrawal](services/guarded-exit/README.md) or [creator wallet](services/creator/growth/README.md) while ordinary capacity remains.

| Question | Pool | Creator registry |
|---|---|---|
| Can I withdraw again? | Read `renewal_capacity(side)`. Require eight spent protected attempts on this asset, full released credit, permission, no positions or pending funding and no reservation for the asset. | Read `exit_status()`. Require all four original terminal attempts spent, a full refusal, no pending transfer and no remaining rights. |
| What am I approving? | [Review with the owner wallet](services/renewals/README.md). Sign `renew_withdrawal` for the whole available balance to the caller's default account. Bind both fees, ledger, side, epoch, sequence and expiry. | [Review with the creator client](services/creator/exit12/README.md). Sign `withdraw_exit` for the whole manager balance. Bind owner, fee, ledger, revision, prior time, sequence and expiry. |
| What if the transfer reply is missing? | Read `renewal_status(side, id)`. Check the exact ledger block with `verify_renewal_receipt` and apply it once with `reconcile_renewal_at`. An operator can supply the same evidence with `assist_reconcile_renewal_at`. | Read `exit_receipt(sequence)`. Use `reconcile_exit` against the original transfer. A missing or unrelated block leaves the reservation intact. |
| What if the ledger refused? | A definitive refusal, including BadFee, restores the full credit. Recheck the fee before fresh consent. Ordinary fee holds still use their original remedy. | A definitive refusal restores the credit. Confirm the current manager fee before requesting another withdrawal. |
| How much recovery capacity remains? | Eight protected renewals per owner per asset, then 65,536 shared. First renewal immediately eligible after release. Later admissions are at least 900 seconds apart. | Sixteen protected renewals per owner, then 5,600 shared. First eligible 60 seconds after the final ordinary admission. Later waits start at the prior resolution and last 900 seconds for protected attempts or one day for shared attempts. |

The five-minute consent window and the waiting periods are local design choices. Expiry prevents a fresh admission. It never proves that an earlier payment failed. An amount at or below the fee remains available in the book. A promised above-fee payout is reserved immediately.

**If the submission itself disappeared**, use [same-number review](services/renewals-resubmit/README.md) on the original pool. The wallet checks every signed version before offering a new review. When no row exists, the most recent signed expiry has passed and the eligible sequence is still the same, an owner may authorize that number again. A delayed original can still win the race. Both versions use the same unique key. No background process submits a new withdrawal. [Both race orderings](services/renewals-resubmit/target/keep-final3.json) paid once per asset. Use the same-number adapter’s `inspect()` after any replacement because the first version can differ from the accepted one. The registry client still depends on the original journal and a conclusive receipt for ambiguous submissions.

For wallet and support screens retain the operation type, original service, caller, ledger and number. Ordinary request 1, ledger 0 renewal 1 and ledger 1 renewal 1 can coexist. Block 0 is valid. A zeroed status means the caller has no visible row under that lookup. A controller can present evidence for a pool renewal but cannot redirect it.

## Supported upgrades

Use the full hashes in the [image inventory](evidence/renewals12.json). The short identifiers below are for reading the table. A fresh install is ineligible as a substitute for any KEEP image.

| Current pool | Exact build 12 image | Local checks |
|---|---|---|
| Empty | [candidate12](target/candidate12/rangeswap.manifest.json) `14c1f58b191a` | [Unseeded activation](target/c12-activated.json) and [growth](target/c12-lp-growth.json) |
| [candidate11](target/candidate11/rangeswap.manifest.json) | [upgrade1112](target/upgrade1112/rangeswap.manifest.json) `e8152a649ca1` | [Selected order](target/renewal3-ordinary1112.json), [rollback](target/renewal3-rollback1112.json), [terminal owner](target/exit12-test/keep12.json) |
| [upgrade1011](target/upgrade1011/rangeswap.manifest.json) | [upgrade101112](target/upgrade101112/rangeswap.manifest.json) `bb9fa5634cac` | [Selected order](target/renewal3-ordinary101112.json), [rollback](target/renewal3-rollback101112.json), [foreign receipt](target/renewal-trusted_keep101112.json) |
| [upgrade911](target/upgrade911/rangeswap.manifest.json) | [upgrade91112](target/upgrade91112/rangeswap.manifest.json) `4707dffed11b` | [Selected order](target/renewal3-ordinary91112.json), [rollback](target/renewal3-rollback91112.json), [foreign receipt](target/renewal-trusted_keep91112.json) |

Every pool image preserves the constructor and all 91 expanded Wire descriptors. Seven renewal methods were added. The existing book layout, ordinary request index and execution definitions remain in use. The new Rechain action is appended. The higher physical limits are bound when the history is opened. Neither an upgrade nor a renewal resets earlier usage.

See [registry recovery and conversion](REGISTRY12.md) and its [32 exact-image reports](evidence/registry12.json). Upgrade the [strict V2 registry](target/reg11-strict/release/build/registry.manifest.json) to [this V3 successor](target/reg12-strict/final/build/registry.manifest.json) `617404e844da`. Keep the old image available to read and test. V3 retains 55 methods and adds four recovery methods. It migrates the V2 indexes and starts with empty supplementary withdrawal indexes. [Skipping V2 is rejected](target/reg12-strict/final/rollback.json). A [separate refusal](target/reg12-strict/final/rollback-v2.json) covers a mismatched upgrade contract. The [registered pool paths](target/reg12-rotation/README.md) check the intervening deployments and controller changes. Serialize updates for a creation. On conflict, read its recorded hash and revision again before deciding whether another governance approval is needed.

Follow the [business and dispatch fence procedure](UPGRADE.md). Verify the pinned predecessor, drain outstanding work, pause dispatch, then verify callbacks and timers. Retain the old canister and evidence throughout. A rejected installation must preserve old balances and pending work. A successful installation requires verification of those same obligations before reopening. Refuse clearance when evidence or owner access is incomplete.

## What passed locally

- The [same-image control](target/exit12-test/control4.json) reached 32,784 ordinary requests, the last 64-bit request number and sixteen refused withdrawals. Both assets had 4,000 units available. The [upgrade](target/exit12-test/keep12.json) retained that state, recorded nine additional refusals, used two shared slots and paid each ledger once. One reply was lost. The owner supplied its exact block. [Authenticated consent](target/consent12/offer/rehearsal-1.json) exercised 11 new offers, 22 replays and 117 rejected previews.
- [Certified replay](services/renewal-audit/README.md) reopened 4,112 encrypted history pages, verified both certified tips through 32,890 records and matched all 32,784 ordinary and 11 renewal statuses. It rejected 66 altered or repeated renewal actions. [Retirement inventory](services/retirement-renewals/README.md) retained the disputed reservation until a verified receipt arrived. Clearance remained closed.
- The [pressure exercise](verification/renewals/pressure.rs) used a synthetic prior count, then applied the real reducer to 65,536 original terminal withdrawals and 131,072 renewals for 4,096 owners. One owner consumed every shared slot on one asset. All other owner and asset combinations retained their protected rights. The [native result](target/renewal-pressure12-1.log) includes 8,191 simulated paid legs and 25 available units on the exhausted side. It does not measure storage on a canister with over a million physical rows.
- [Registry scale](target/reg12-strict/final/scale.json) retained 32,768 ordinary admissions, 1,024 funded owners, 1,024 rights and a pending final withdrawal through conversion. The settlement exercise paid 6,152 units across 1,024 withdrawals. A [separate quota run](target/reg12-strict/final/quota.json) exhausted sixteen protected and 5,600 shared slots with repeated refusals. A different owner could still exit. [Creator consent and recovery](services/creator/exit12/target/checked/report.json) also passed on the exact image.
- The locally installed DFINITY ledger and archive tests passed with both [V2](evidence/registered12.json) and [V3](evidence/registered12v3.json). They cover indexed receipts, route changes and lost replies. The creation-fee ledger was a fixture.
- [Pool evidence](evidence/renewals12.json) includes 97 reports across installs, upgrades and expected refusals. Each image passed the same twenty fresh scenarios. Both native feature sets passed 105 tests. The one fixture-dependent test ran separately with certified history in the [private replay](target/audit12-replay.log). The [integrated plan](target/plan12-integrated/report.json) passed 48 checks. [Funding and payment](target/qualified12/report.json) and [position, order and Reactor paths](target/qualified-exit12/report.json) matched seven specific bounded workflows. The [registry plan](target/exit12-reg/gate6/report.json) passed 105 checks, including 16 models, 63 fault controls and 24 installed checks. Its separate build differs from the exact V2 successor.
- The [pool model](target/renewals12-d1/report.json) explored 2,176 distinct states, reached seven witnesses and detected all ten injected faults. [Integer bounds](verification/renewals/BOUNDS.md) include 11 unsatisfiable violation searches, three feasible edge cases and twelve fault controls. The ceiling is 1,206,608 rows and 4,524,288 Rechain records. These logical limits do not establish physical capacity.

### Measurement

[Compare active and idle costs](evidence/comparison12.html) in the interactive chart. [Three paired runs](evidence/paired-build12.json) used the same local PocketIC host and checked matching gross outputs on the pinned Motoko pool and the fresh RSX image. Costs are pool-side cycles. Each trade figure is the median of three means over 32 trades. Wallet and ledger costs outside the pool are excluded.

| Operation | ICPSwap | RangeSwap |
|---|---:|---:|
| Open a position | 90.55 million | 32.91 million |
| Trade from credit | 227.78 million | 27.16 million |
| Wallet trade | 344.00 million | 115.41 million |
| Four simulated quiet days | 6.625 billion | 7.080 billion |

The [idle comparison](evidence/idle12.json) adjusts for probes. Cumulative cost crossed over on day four. Some profile stack and source metadata was truncated. Execution and instruction counts were retained. The [seeded workloads](evidence/workload12.json) settled 232 submissions with 212 fills, 20 full refunds, 32 recoveries, no timeouts and no ending backlog. Host timings vary with load. No deployment throughput target follows from these runs.

[Maximum LP occupancy](target/c12-lp-growth.log) reached 10,000 live positions, 20,000 initialized ticks and 64 active orders. The test rejected the next position without changing balances, completed an owner exit and reused the released space. Separate [large crossing](target/c12-lp-edges.log), [funded refusal](target/c12-lp-funded-refusal.log), [sweep](target/c12-lp-sweep.log) and [retirement](target/c12-lp-retirement.log) exercises passed.

## Recheck the saved evidence

Read the scripts before running them. Use the [local toolchain](README.md#run-the-local-pool) and the frozen directories named in the reports. Commands below run from the RangeSwap directory in Bash.

```sh
set -euo pipefail
python3 -I -B tools/verify_renewals.py | cmp - evidence/renewals12.json
python3 -I -B tools/workload12.py | cmp - evidence/workload12.json
python3 -I -B tools/verify_indexed.py | cmp - evidence/indexed11.json
python3 -I -B tools/qualify_registry11.py --historical | cmp - evidence/registry11.json
python3 -I -B tools/qualify_registry12.py | cmp - evidence/registry12.json
python3 -I -B tools/registered_ledgers12v3.py
(cd target/idle12 && python3 -I -B check.py | cmp - ../../evidence/idle12.json)
z3 verification/renewals/Envelope.smt2
python3 -I -B verification/renewals/pressure.py
```

The three KEEP artifacts were verified at build time under the predecessor source paths. Those paths were restored to their original versions. Running standalone `cdk-rsx verify` for a successor against the restored path reports different source. The pool verifier checks the archived contents, every sealed output and the 508 frozen project files under each corresponding `target/src-upgrade*` snapshot. The registry's current source is V3. Use the historical mode above to verify its V2 evidence. The files under `target` are needed to reproduce these checks.

## Remaining release decisions

The [parity inventory](../PARITY.md) still has partial, changed and open upstream methods. The headless wallets require a trusted host and durable private storage. Catalog coverage, full transaction export, older token adapters, safe retirement, recovery when receipt evidence never arrives and capacity migration remain incomplete. The new allowances are finite. A user can still have backed credit after consuming the last available attempt. The model checks cover bounded cases and leave universal implementation correspondence unresolved. Independent review, a recovery exercise with durable external infrastructure and an operational capacity budget remain release blockers.
