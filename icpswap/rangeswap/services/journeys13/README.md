# RangeSwap local journeys · 19 December 2026

**All 22 journeys have a local exercise. Production readiness remains unverified.** This guide links the [service specification](../../../SPEC.md) to results on build 13, registry V4 and the named companion services. Use [the method inventory](../../../PARITY.md) for a narrower question about one original actor or method. The inventory includes older releases. Its totals across 263 declarations are 112 with a local exercise of core behavior, 128 partial, 19 deliberate differences and four open. Supplemental exercises here do not silently change those classifications.

The [machine-readable index](evidence.json) identifies the prepared [unseeded pool](../../target/candidate13/rangeswap.manifest.json), [registry](../../target/reg13-strict/final/build/registry.manifest.json), [installer](../../target/installer13-roster/exact/checked/build/releases.manifest.json), [fee receiver](../fees-v3/README.md) and reports. The [build guide](../../BUILD13.md) covers the four upgrade paths. These were separate disposable PocketIC installations. Each exercise lists its own participants. Some runs use a simulated registry identity. The wallet examples are headless.

## A trader reconnects after a payment

[Run one](../../target/trader13-current.json) and [the independent repeat](../../target/trader13-repeat.json) produced identical RSX reports. The [scenario](../../test/wallet/registered13.mjs) verifies vaults, subaccounts, the private export and ledger height. The [receipt](trader.json) preserves the observations and input hashes.

1. The wallet resolves creation 8. Both tokens have the same symbol. The wallet checks their ledger principals and rejects the wrong signed-in account. The maker funds 2,996 token 1 atoms by ICRC-2 and opens the range [−60, 0) with 1,000,215 liquidity. The pool had no initial inventory.
2. The trader stages 4,003 token 0 atoms. A stale prompt cannot repeat the transfer. Reopening discovers the funds and sweeping them credits 4,000. The full-size request exceeds available liquidity. The wallet shows the maximum of 3,015 before the user explicitly allows a partial fill.
3. The trade takes 3,015, including a fee of 10. The trader keeps 985 available and receives 2,995 token 1 atoms as pool credit. A separate withdrawal reserves all 2,995 for a chosen subaccount. Its ledger fee is 2 in this fixture. The ledger pays 2,993 but the reply is lost.
4. The wallet shows a hold and asks for reconciliation. Both wallet and pool refuse a second withdrawal against that hold. The controller sees four completed transactions. Another principal and a wrong block cannot clear the hold. The owner submits block 7 with `reconcile_at`. Completion five appears, with that subaccount and block. Repeating the original submission creates no extra transfer or history row.

Automatic delivery reserves the promised amount as part of the decision. An amount at or below the transfer fee instead remains available. A missing reply never makes a hold spendable. The [ledger runs](../../target/registered13v4/README.md) include different token fees. Read the fee attached to the particular leg.

## Journey matrix

| Journey | Local result and evidence | Remaining limits |
|---|---|---|
| J1 Discover | [Catalog](catalog/README.md) resolved a reversed pair and retained the removed pool. [Wallet](trader.json) checked distinct ledgers sharing a symbol. [Full pages](catalog/target/size-v4/run-1797663863.log) decoded 32 pools per call. | Confirm pool and creation number again after a replacement. |
| J2 Authorize | [Consent](wallet/README.md) checked two display formats and matching Wire bytes. [Catalog](catalog/README.md) refused invalid requests. [Authority](../authority-checks/README.md) kept controllers fixed. | No deployed browser signer or delegated trusted origins. |
| J3 Fund | [Trader](trader.json) reopened a staged transfer. [ICRC fixtures](../../evidence/registered13v4.json) exercised both registry entry paths. | The original service supports additional legacy token standards. |
| J4 Withdraw | [Block 7](../../target/trader13-current.log) settled once after an uncertain payment. [Renewals](../../target/c13-matrix-renewal.json) use separate IDs. | A ledger that cannot supply evidence can leave funds reserved. Retries have finite budgets. |
| J5 Recover another token | [Returns](returns/README.md) checked owner staging, revocation, archived receipts, late transfers and dust. | Only trusted token ledgers qualify. This cannot identify the owner of arbitrary transfers into a shared account. |
| J6 Preview | [Wallet](../../test/wallet/registered13.mjs) stopped the full-size trade and showed 3,015 as its limit. [Operation matrix](../../target/c13-matrix.json) covered six trader routes. | A quote cannot reserve liquidity. |
| J7 Trade pool credit | [Partial fill](trader.json) kept the unspent 985 available and credited 2,995. | Settlement to an external account needs a withdrawal on this route. |
| J8 Trade from the wallet | [Local DFINITY ledgers](../../evidence/registered13v4.json) matched payment receipts. [Client tests](wallet/README.md) exercised both funding modes. | Test roots and ledger versions are local. Automatic payments settle independently. |
| J9 Open or add liquidity | [Creator to LP](wallet/README.md) opened position 1 while the pool was restricted. A separate increase exceeded the signed floor after a price move. | Approval, funding and mint are separate commits. |
| J10 Check and claim income | [LP client](../liquidity-client/positions-scenario.mjs) checked accrued and remaining income and leg outcomes. | A completed accounting decision can still have an unpaid leg. |
| J11 Reduce or close | [Position and replacement runs](wallet/README.md) reduced a range, returned a refused payment and closed the old pool's position. | An uncertain transfer stays reserved on the old pool. |
| J12 Find or transfer | [Approval and transfer](wallet/README.md) changed the owner. [Discovery](catalog/target/size-v4/README.md) found the first and last holdings across 65 paid activations, including one beyond the 64-pool cache. | [Direct recovery](../portfolio/README.md) also found four positions across 128 pools. Check direct ownership before signing. |
| J13 Place and monitor | [Order test](wallet/README.md) placed a single-sided range and tracked an automatic exit. [Pressure run](../../target/c13-lp-growth.json) held 64 active orders. | Successful automation can consume a user's next request number. |
| J14 Cancel and close | [Cancellation](../liquidity-client/positions-scenario.mjs) checked the expected order, principal minima and recipient. | Re-read the position if execution wins a race with cancellation. |
| J15 Create | [Verified price](../creator/pricing/README.md) rejected an incorrect display before funding. [Creator](wallet/README.md) recovered activation and funded the first LP. | The application still has to pin the peers, read scales and obtain consent. Creation depends on an eligible candidate. |
| J16 Return a right | [Pricing scenario](../creator/pricing/target/release/activation.json) returned the original three atoms after repricing to five. [Switching prompts](../creator/pricing/target/release/overlap.json) preserved an accepted request and released a rejected one. [Registry recovery](wallet/README.md) covered repeated refusals. | Returning a right credits the manager wallet. A withdrawal is separate. |
| J17 Resume from activity | [Reconnect](trader.json) and [receipt checks](../../evidence/registered13v4.json) covered held and paid legs, owner isolation and exact replay. | Preserve the original pool, owner, operation type and leg. |
| J18 Investigate | [Certified history](../transaction-audit/README.md) recovered old decisions. [Ledger evidence](../../evidence/registered13v4.json) separated confirmed transfers from held ones. | A certified Rechain tip does not certify local exports or another ledger's balances. |
| J19 Collect revenue | [Fee exercises](fees/README.md) followed a protocol claim, conversion, governance receipt, two lost replies and a passcode return. The governance account received 1,177 atoms. [Eleven paired exercises](fees/successor.json) matched after the [32-route fix](../fees-v3/README.md). | A governance payment proves no supply reduction. That receiver retained 32 identities. The [V4 successor](../fees-v4/README.md) covers 128 and retains historical keys. |
| J20 Export activity | [Reactor and catalog](catalog/README.md) confirmed four fills. [Receiver](../transaction-receiver/README.md) rebuilt 107 records. [History](../transaction-history/README.md) distinguishes export acknowledgement from settlement. | Protect the private journal, its encryption key and controller access. |
| J21 Govern and upgrade | [Registry](../../REGISTRY13.md) checked four predecessor paths. [Installer](../release-images-v2/README.md) preserved approvals. [Batch client](../installer-roster/README.md) recovered a missing reply. [Setup](../installation-cost/README.md) measured temporary storage. | Controllers and trusted origins cannot be changed through the four open batch methods. A batch can commit on some services first. |
| J22 Retire | [Replacement](returns/README.md) verified six lost replies, rejected receipts from the other generation and preserved each owner's funds. | The old pool remains available for claims. Destructive clearance stays disabled. |

## Check retained results offline

From `rangeswap` use [the pinned local tools](../../README.md#run-the-local-pool). Keep the original absolute paths, manifests, generated clients, reports, logs and target trees. Review the [index checker](check.py), [controls](test_check.py), [trader verifier](trader.py) and each linked suite before running commands. These commands do not install dependencies.

```sh
set -euo pipefail
python3 -I -B services/journeys13/trader.py | cmp - services/journeys13/trader.json
node services/journeys13/catalog/verify.mjs
python3 -I -B services/journeys13/fees/recheck.py
python3 -I -B services/journeys13/fees/compare.py
python3 -I -B services/fees-v3/recheck.py
python3 -I -B services/journeys13/test_check.py
python3 -I -B services/journeys13/check.py
python3 -I -B services/fees-v4/recheck.py
python3 -I -B services/fees-v4/test_evidence.py
(cd target/routes14/cost && python3 -I -B check.py | cmp - results.json)
(cd services/portfolio && python3 -I -B recheck.py | cmp - target/result.json && python3 -I -B recheck.py target/repeat | cmp - target/result.json)
```

The index checks links between recorded results and exact binaries and sources. [Build checks](../../BUILD13.md#verify-the-retained-evidence) validate the pool and registry captures in depth. The [wallet](wallet/README.md), [price guard](../creator/pricing/README.md), [returns](returns/README.md), [catalog](catalog/README.md) and [fee](fees/README.md) suites describe independent reruns. Preserve the negative cases alongside successes. Repeated runs, expected refusals and checks of the same routes on multiple images have distinct purposes. A passing count is insufficient to infer branch coverage, indefinite progress or security.

The [release assessment](../../IMPLEMENTATION.md#release-blockers) tracks finite histories, service limits, unresolved ledger outcomes, recovery and independent review. This evidence supports local development only.
