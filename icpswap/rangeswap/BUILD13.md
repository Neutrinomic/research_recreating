# Build 13 · Private settlement history and populated upgrades

**Use local PocketIC only.** This build adds private trade and position history, an encrypted local receiver and recovery through a populated upgrade. The [release assessment](IMPLEMENTATION.md#release-blockers) still rules out real funds. The [inventory](../PARITY.md) distinguishes exercised behavior from remaining differences with ICPSwap.

The [22-journey matrix](services/journeys13/README.md) gives a worked trade, links each exercise to its inputs and explains pending work. Across the cumulative inventory of 263 ICPSwap methods, 112 have a local exercise of core behavior, 128 have partial coverage, 19 have deliberately different contracts and four lack a counterpart. The [creator price check](services/creator/pricing/README.md) prevents an incorrect scale from reaching a funding instruction or activation. The [original wallet and LP replay](services/journeys13/wallet/README.md) includes the example that exposed the mismatch.

## When a payment is late

A trader withdraws 50 atoms. The ledger reports that the approved fee has changed. The 50 remain reserved. Other customers continue trading. The original owner can inspect the fee hold throughout. The public Reactor feed can already show a committed fill. The private completed-transaction feed omits the held withdrawal until settlement.

In the [upgrade exercise](target/tx13-keep1213.json), the withdrawal was transaction 6. An operator indexed four old slots, the pool accepted a new position, and the original client resumed the withdrawal after the ledger fee returned to the signed value. The new position appeared at sequence 111, then withdrawal 6 at sequence 112. A scheduled order exit settled at 113. Only the ledger receipts demonstrate the payments. An acknowledgement removes a delivery from the pending list and leaves the archive intact.

| Task | Where to look |
|---|---|
| Find a personal payment | Use the [wallet receipt](test/wallet/README.md) with the original pool, signer, request and leg. Renewal numbers occupy a separate namespace. |
| Check an open obligation | Look at the owner status or authorized monitor. A missing completion record is insufficient evidence to retry. |
| Collect completed transactions | Use the [controller receiver](services/transaction-receiver/README.md) and its private journal. Keep the key and backup separate. |
| Inspect the local journal | Open the [operator history view](services/transaction-history/README.md) to filter by actor, owner or position and distinguish pending delivery from a held payment. |
| Compare an older record with its financial history | Use the [certified replay](services/transaction-audit/README.md) from genesis and verify the original upgrade boundary. |
| Read aggregate market activity | Use the [redacted Reactor feed](src/activity/mod.rs) and [catalog](services/index/README.md). Never publish private transfer records here. |

## Delivery contract

The [seven new Wire methods](verification/transactions/CONTRACT.md) require a current authenticated controller. The previous constructor and all 98 existing Wire methods retain their expanded contracts. The [source comparison](verification/transactions/ORIGINAL.md) maps the 12 original transaction variants to the new [record fields](verification/transactions_projection/README.md). Position approval and protected withdrawals are distinguishable. Settlement preserves optional ledger block zero, the exact payment fee, net amount and historical dust kept in the pool. A later credit spend does not change that earlier record.

1. Independently identify the network, approved pool image, original pool principal, creation, ledger pair and controller. A replacement pool for the same pair is a different history.
2. Check `get_swap_record_state`. During conversion `pending` includes completed legacy rows that are still invisible. Advance `prepare_transaction_index` by at most 100 physical slots per call. Index progress can stop under a dispatch pause. No ledger call depends on this work.
3. Use replicated `read_transactions` for the controller journal. An empty selector reads pending deliveries. A numeric selector reads the retained archive after that sequence. Begin at zero to rebuild after loss or replacement. Page limits default to 100 and clamp to 100. Zero reads nothing.
4. Save the exact page under unique pool and transaction keys in one durable transaction. Read it back before confirming. `delete_synced_data` checks pool, creation, count and every field of every row before clearing any pending flag. Changing the last item rejects the entire page. A duplicate or reordered exact subset is safe. The original ICPSwap ID-only acknowledgement is intentionally unsupported.
5. On a lost reply check the local saved and confirmed sequences, then repeat the exact echo after comparing it with the retained record. The pool cannot verify the controller's disk write. Losing a journal requires a rebuild and independent verification of the source. Never replay a payment to repair the journal.

Trade and position requests enter this archive once every associated leg is terminal. A separate staging return, protocol treasury movement, policy decision or in-flight obligation belongs to its own evidence source. Old records can lack market and LP fields. An unlocked order that may have been resized has no inferred original input on cancellation. Treat missing evidence as unknown.

## Supported upgrades

The [memory conversion](src/book/upgrade.rs) carries forward the existing indexed book, including renewal counters, without scanning every old record during KEEP. It freezes the Rechain height and tip. The old settled prefix is reconstructed in admission order because old versions did not record the complete settlement order. Live completions append after this reserved prefix. An old operation settling during conversion occupies one later sequence. Only a contiguous prefix is visible.

| Previous pool | Prepared Wasm prefix | Local evidence |
|---|---|---|
| Fresh | [`b0138e9289f0`](target/candidate13/rangeswap.manifest.json) | [Page limits and revocation](target/c13-pages.json), [same-image restart](target/tx13-reopen.json) |
| 12 | [`f54b247e3f65`](target/upgrade1213/rangeswap.manifest.json) | [KEEP](target/tx13-keep1213.json), [rejection](target/tx13-rollback1213.json), [interrupted indexing](target/tx13-interrupted1213.json) |
| 11 → 12 | [`4a1779503cf0`](target/upgrade111213/rangeswap.manifest.json) | [KEEP](target/tx13-keep111213.json), [rejection](target/tx13-rollback111213.json), [interrupted indexing](target/tx13-interrupted111213.json) |
| 10 → 11 → 12 | [`7894728e3c82`](target/upgrade10111213/rangeswap.manifest.json) | [KEEP](target/tx13-keep10111213.json), [rejection](target/tx13-rollback10111213.json), [interrupted indexing](target/tx13-interrupted10111213.json) |
| 9 → 10 → 11 → 12 | [`cf9114e39707`](target/upgrade9111213/rangeswap.manifest.json) | [KEEP](target/tx13-keep9111213.json), [rejection](target/tx13-rollback9111213.json), [interrupted indexing](target/tx13-interrupted9111213.json) |

Preserve the previous business mode. Fence business writes and drain logical and physical Takt work before upgrade. A verified receipt can be accepted before its callback has applied. Wait for the terminal operation and recheck the dispatcher. Verify the upgraded pool identity, history, ownership, balances, pending legs and old client before allowing new trades. A failed installation must leave the previous version usable. Successful installation alone cannot authorize reopening.

[Registry V4](REGISTRY13.md) recognizes these specific paths and checks the ordered management history, digest, caller, timestamps, version and controllers. The [authority tests](services/authority-checks/README.md) cover a registry upgrade and fresh deployment with two pools. The original batch requests to change controllers or delegate trusted origins were refused. Both controller pairs remained intact, a permitted role update worked and an owner received 97 atoms once after a fee of 3.

## Installer permissions and temporary uploads

The [installer-role release service](services/release-images-v2/README.md) keeps the original eleven methods and adds five methods to review, replace and verify two uploaders. It leaves the separate approver and registry unchanged. In the exact upgrade [`d548799d` → `c0ae6629`](services/release-images-v2/evidence.json), 15 prior approvals and a sealed 4 MiB session survived. The prior version remains at its original path. The sibling's fresh build has a separate compiler identity. The exact candidate passed 8,192 consecutive changes on PocketIC. Native checks exercised the finite 65,536 revision ceiling.

The [operator batch](services/installer-roster/README.md) binds every target and prior state to one approved plan. A lost reply requires reading the matching immutable receipt. If an uploader loses access mid-session the independent approver must clear that exact abandoned session before restarting. The [local 16-service run](services/installer-roster/evidence.json) measured about 738.8 million cycles over 96 replicated updates. Only individual service commits are atomic.

The [local upload experiment](services/installation-cost/README.md) requires an idle unused fixture and exclusive control of all writers. Eight released slots saved 8 MiB. The checked action cost 23.53 million cycles across the registry and pool with an estimated break-even time of 2 hours 38 minutes. It preserved an unexpected ninth chunk by refusing the entire operation. The ordinary registry still retains uploads. Do not apply this helper to a shared store.

## Creator approvals and fee discovery

The [creator client](services/creator/pricing/README.md) checks both decimal counts before funding, issuance and activation. On two ledgers reporting eight decimals, using six for the second made a reversed price of 0.25 appear as 25. The raw Q96 stayed identical. The [installed client](services/creator/pricing/target/release/activation.json) refused the wrong display and matched the corrected price to both consent and pool state. During [competing prompts](services/creator/pricing/target/release/overlap.json), an actual non-admission released the matching journal entry. An accepted request stayed recoverable after the prompt had closed.

The original receiver stopped at 18 active pools in the [registry pressure test](services/fees-v3/target/checked/upgrade_capacity.log). Its traversal allowance could not decode the next row. The [compatible successor](services/fees-v3/README.md) raises that allowance only for the registry page. The old client then synchronized 19 and the new client reached 32. Route 33 produced a capacity refusal with the last complete route set intact. Retiring the extra, unimported pool restored discovery. Imported identities still occupy slots. The [paired scenarios](services/journeys13/fees/successor.json) reproduced all eleven original business logs including a payment with an unresolved reply across restart. The 27 Wire methods stayed identical.

## What passed locally

- [134 pool reports](evidence/transactions13.json) cover 22 fresh cases on each of five images, five additional liquidity pressure cases, one renewal workload, four upgrade cases on each predecessor, one restart and one populated large upgrade. These include repeated scenarios on different images. The [operation matrix](target/c13-matrix.json) exercised 29 decisions with six trader routes and nine LP commands. The [renewal case](target/c13-matrix-renewal.json) checked distinct records despite owner request number reuse.
- [32,778 retained operations](target/tx13-saturated.json) included a lost renewal reply reconciled before KEEP and one held ordinary withdrawal. The original client resumed transaction 32,768 after a new LP action. All 32,779 sequences were checked and acknowledged, with independent ledger totals. An [earlier negative trial](target/saturated-pre1213a-frozen.json) exercised the Takt shutdown guard on a preview. The final saturation scenario is separately pinned in the summary.
- [LP pressure](target/c13-lp-growth.json) reached 10,000 live positions, 20,000 initialized ticks and 64 active orders. The [index envelope](verification/transaction_limits/BOUNDS.md) allows up to 1,206,608 physical rows across all budgets. That maximum was not exercised. A widest typed 100-record acknowledgement encoded to 87,842 bytes. A 101-record request also fits under 96 KiB, so the count guard matters.
- [Local ICRC fixtures](target/registered13/README.md) exercised both admission paths against registry [V3](evidence/registered13v3.json) and [V4](evidence/registered13v4.json). The [V4 replay](target/registered13v4/README.md) checked both the registry and ledger identities. Each version passed seven scenarios and seven matching repeats. Nine settled private legs matched distinct certified ledger records. A separate 198 atoms stayed reserved. These are local trust anchors, DFINITY ledger builds and a test creation-fee ledger.
- The [receiver](services/transaction-receiver/evidence.json) recovered a lost acknowledgement for 100 records, restarted and rebuilt 107 records with a replacement controller on each of two paths. [Replay](services/transaction-audit/target/run-_cvuafz8/replay.json) verified the 104-record old tip in 109 final financial records. The detached run recovered 30 old decision prices and 14 LP commitments. Only the Rechain tips in that exercise were independently certified. The local replica supplied export and balance observations.
- Native tests passed 114 cases under each of two feature configurations. The ordinary suite skips its one external-history test. The dedicated audit supplies the captured history separately. The [integrated plan](target/plan13-integrated/report.json) passed 48 checks. [Funding and settlement](target/qualified13/report.json) and [LP, order and Reactor paths](target/qualified-exit13/report.json) matched seven conditional workflow traces. No proof establishes universal implementation correspondence.

| Bounded model | Distinct states | Witnesses | Detected faults |
|---|---:|---:|---:|
| [Export ordering and upgrade](target/transactions13-d1/report.json) | 11,880 | 7 | 13 |
| [Decision detail](target/projection13-design2/report.json) | 2,180 | 9 | 11 |
| [Completion accounting](verification/transaction_limits/target/design2/report.json) | 891 | 6 | 11 |
| [Batch validation](verification/transaction_ack/README.md) | 54 | 6 | 15 |
| [Local receiver](services/transaction-receiver/target/checked/report.json) | 650 | 7 | 9 |
| [Operator history](services/transaction-history/evidence.json) | 196 | 5 | 10 |
| [Historical recovery](services/transaction-audit/target/checked/report.json) | 33 | 3 | 7 |

Z3 additionally checked 13 [arithmetic obligations](verification/transaction_limits/Limits.smt2), five witnesses and ten controls. These models assume immutable terminal rows, accurate receipt and status inputs, correct access enforcement and the persistence guarantees named in their individual plans.

The repeated [IC and ICRC reference checks](REFERENCE.md) covered all 32 example configurations. [Shared RSX checks](SHARED.md) ran 22 positive cases and detected five deliberate faults. The [arithmetic checks](ARITHMETIC.md) repeated 12 payout obligations, 13 vault checks, the SDK arithmetic suite and independent integer vectors for pricing, fills and rounding. The resulting summaries matched the retained evidence byte for byte. The SDK examples describe their reference systems. The application still depends on exact ledger semantics, honest evidence and the installed behavior of each participant.

## Costs

The [interactive comparison](evidence/comparison13.html) uses the pinned Motoko pool and the same ledger fixtures. Values are pool charges. Peer work and receiver hosting are separate.

| Operation | ICPSwap V3 | Build 12 | Build 13 |
|---|---:|---:|---:|
| Open an LP position | 90.55 M | 32.91 M | 33.39 M |
| Trade from credit | 227.78 M | 27.16 M | 27.60 M |
| Wallet trade | 344.00 M | 115.41 M | 116.74 M |
| Four simulated quiet days | 6.625 B | 7.080 B | 7.094 B |

The [three paired runs](evidence/paired-build13.json) used 32 alternating swaps per route. Gross amounts, custody, price and liquidity matched. The new archive coincided with a 1.64% increase for pool-credit trades and 1.15% for wallet trades relative to build 12. Extra page charges account for most of the sampled increase. Some profiler stack and source metadata was truncated. [Cumulative quiet cost](evidence/idle13.json) exceeded upstream on the fourth day. A separate [registry installation experiment](target/idle13-options/measured.json) found eight retained management chunks costing 214,312,500 reported cycles per day. The comparison above used direct installs without that retained store.

A [fresh 100-record pull and first acknowledgement](services/transaction-receiver/evidence.json) cost about 137.8 million cycles together. A one-row overlap check when caught up cost 10.1 million. Avoid tight polling. The [seeded workloads](evidence/workload13.json) settled 232 requests with 212 fills, 20 full refunds, 32 recoveries and no ending backlog or timeouts. Neither wall time on a shared host nor these local cycle samples establish production throughput.

## Verify the retained evidence

Review scripts first. From this directory use the [local toolchain](README.md#run-the-local-pool). Keep the original `target` trees, daemon binaries, ledger fixtures, source archives, reports and manifests. Removing build directories will remove necessary evidence.

```sh
set -euo pipefail
python3 -I -B services/journeys13/test_check.py
python3 -I -B services/journeys13/check.py
python3 -I -B services/journeys13/fees/recheck.py
python3 -I -B services/journeys13/fees/compare.py
python3 -I -B services/fees-v3/recheck.py
python3 -I -B tools/test_current13.py
python3 -I -B tools/verify_transactions.py --current | cmp - evidence/transactions13.json
python3 -I -B tools/workload13.py | cmp - evidence/workload13.json
python3 -I -B tools/registered_ledgers13v3.py
python3 -I -B tools/registered_ledgers13v4.py
python3 -I -B tools/verify_renewals.py | cmp - evidence/renewals12.json
python3 -I -B tools/qualify_registry12.py --historical | cmp - evidence/registry12.json
python3 -I -B tools/qualify_registry13.py | cmp - evidence/registry13.json
(cd target/idle13 && python3 -I -B check.py | cmp - ../../evidence/idle13.json)
python3 -I -B target/idle13-options/check.py | cmp - target/idle13-options/measured.json
(cd services/installer-roster && python3 -I -B verify.py | cmp - evidence.json)
(cd services/release-images-v2 && python3 -I -B verify.py | cmp - evidence.json)
(cd services/installation-cost && sha256sum --check --quiet proof/dependencies.sha256 && node evidence.mjs target/checked | cmp - evidence.json)
(cd services/authority-checks && node evidence.mjs target/checked)
z3 verification/transaction_limits/Limits.smt2 | cmp - verification/transaction_limits/target/bounds.log
```

The `--current` option also requires all 78 current pool source, build and design files to match. Omit it for a historical archive after a later change. The RSX compiler binds to the project path. Each KEEP build ran under the corresponding predecessor path. The earlier tree was then restored and reverified. A standalone verification of the successor at the restored older path sees different source. [The pool verifier](tools/verify_transactions.py) checks all 19 outputs per image, decodes archived files, compares 583 frozen project inputs and checks original client contracts. The [registry guide](REGISTRY13.md) covers the separate registry manifest and verification.

## Release boundary

This is a local backend and set of headless clients. It has finite retention, a bounded upgrade history and a single authenticated controller trust boundary for private reads. Every additional controller can read the entire archive. Controllers can also replace code. Private journals need independent key custody, backups and recovery rehearsals. Export acknowledgements are operational state outside the financial chain. Replaying only that chain can redeliver records. Independently review source and infrastructure, prove a capacity and recovery plan, verify authority and data retention, and reconcile the [open product differences](../PARITY.md) before considering any release.
