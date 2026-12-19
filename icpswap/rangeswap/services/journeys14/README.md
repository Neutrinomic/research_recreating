# RangeSwap local journeys on build 14

**All 22 journeys in the [specification](../../../SPEC.md) have a local exercise. Production readiness remains unverified.** The [method inventory](../../../PARITY.md) tracks a separate question. Of the 263 public declarations at ICPSwap commit `5975bb2`, 112 have local evidence of core behavior, 128 have partial coverage, 19 have deliberate contract differences and four remain open. Those counts include earlier releases. For example, the new wallet can resume activity even though both original J17 methods remain partial.

The [J10 and J12 income overview](../portfolio/income/README.md) adds two local scenarios on registry V5 and a C14 pool. They cover a transfer between pages, stale consent in a second tab, a fee hold, a subaccount payout and a claim after retirement. They leave the historical method counts unchanged.

The [machine-readable matrix](evidence.json) joins every journey to specific evidence and counts each upstream declaration once under its primary journey. The [previous matrix](../journeys13/README.md) remains available for comparison. All canisters, ledgers, accounts and transfers here are disposable local fixtures. There was no mainnet test.

The [C15 protocol claim views](../protocol-claims/README.md) supplement J19 and J21 on the direct C14 image. Both the original and a later C15 restore preserve the receiver’s credit. A longer history exposes its coverage boundary. See [the registered tests](../protocol-claims/evidence.json) and [the measured query and collection costs](../protocol-claims/profile/README.md). These are separate results for the successor image.

[Receiver V5](../fees-v5/README.md) is a later J19 candidate. The [new local market campaign](../fees-v5/market/README.md) tests it with the same build 14 pool, registry V5 and catalog V2. The table and machine-readable matrix below preserve the original V4 run.

The later [registry V6 review](../registry-v6/README.md) covers J15, J16 and J18. Governance can inspect committed manager actions across owners. The [13-method comparison](../registry-v6/PASSCODE.md) explains the access and response differences. The [V6 ledger replay](../registry-v6/registered/README.md) repeats the archived payment and unresolved withdrawal checks with C14. Two [updated market runs](../registry-v6/market/README.md) connect registry V6 with pool C14, catalog V2 and receiver V5.

The [registered upgrade with renewed withdrawals](../upgrade14/renewed/README.md) checks J4, J17 and J21 on registry V6. In the direct run one owner had three requests numbered 1 and exhausted ordinary IDs. A second owner resumed a 100-atom fee hold after reopening. All 32,787 operations settled. All 32,787 records still awaited export acknowledgement.

## Builds and one integrated market

| Service | Manifest | Installed Wasm prefix |
| --- | --- | --- |
| Empty pool | [Build 14](../../target/candidate14/rangeswap.manifest.json) | `ab4d593b` |
| Registry | [V5](../../target/reg14-strict/final/build/registry.manifest.json) | `be4306c8` |
| Catalog | [V2](../../target/index/catalog-growth-v2/build/catalog.manifest.json) | `4b2b5ff7` |
| Fee receiver | [V4](../fees-v4/target/exact/build/fees.manifest.json) | `dff3acdd` |

In [two independent runs with all four services](market/README.md), a user resolved a reversed pair, an LP funded an empty market and a 20,000-atom fill earned 11 protocol atoms. The timer paid the receiver 9 after the ledger fee. Ingesting and acknowledging twice still produced one fill. The catalog held no user funds and did not change the pool or the fee receipt.

Each row below links to the smaller scenario that exercises the relevant behavior. Only the integrated market requires all four listed builds at once. The [fee campaign](fees/README.md) retains the original V1 catalog control. The [upgrade guide](../../REGISTRY14.md) names the distinct images for existing state. The [isolated rebuild](exact/README.md) reproduced the raw and installed pool Wasm exactly at the original compiler paths. A [relocated build](rebuild/README.md) failed upgrade preflight and was excluded.

## How to read a payment

A trade can complete while the ledger outcome is still unknown. Automatic payments reserve the promised gross amount immediately. Amounts at or below the ledger fee remain available. On a missed reply, consult the original owner's [activity](../owner-activity/README.md) before signing another transfer. Verify the pool, creation, ledger, request, leg and destination. Recover a matching block or keep the amount reserved.

In the [trader case](trader/README.md), the user staged 4,000 spendable atoms, accepted a 3,015 partial fill including 10 in swap fees and kept 985. This route credited 2,995 to the pool account. A separate withdrawal reserved those 2,995 while the ledger paid 2,993 to a subaccount. Both wallets showed the hold. Only block 7 closed it. The [balance proof](trader/README.md#what-the-balance-proof-establishes) checks the related automatic payment rules and the three observed refund boundaries. The [wallet-funded case](../registry14/ledgers/README.md) uses different ledger fees and automatically delivers both the output and residual input.

A [separate local rehearsal](../receipts/finder/README.md) found archived block 5 on two independent ledgers after both returns timed out. The same wallet recovered a renewal in another installation after eight protected refusals. Each verification and reconciliation required its own approval.

## Local acceptance by journey

| Journey | Observed behavior | Boundary to preserve |
| --- | --- | --- |
| J1 Discover | The [market](market/README.md) found a reversed pair. The [trader](trader/README.md) distinguished equal symbols. Both [catalog clients](../catalog14/managed/README.md) read 128 registered generations. | Validate ledger IDs, tier and creation again before signing. |
| J2 Authorize | [Wallet consent](wallet/README.md) checked two display formats and exact request bytes. [Authority checks](../registry14/authority/evidence.json) preserved controllers and trusted origins. | There is no deployed browser signer. The four unsupported authority methods remain open. |
| J3 Fund | [Staged funding](trader/README.md) resumed after reconnect. The [ledger suite](../registry14/ledgers/README.md) switched to an approved pull after review. | Coverage depends on the ledger profile and available evidence. Legacy token interfaces remain outside this path. |
| J4 Withdraw | A [lost reply](trader/README.md) kept 2,995 reserved until exact reconciliation. [Renewal scenarios](../owner-activity/regression/README.md) exercised the independent request sequences. | Repeated refusals consume finite recovery budgets. Unknown effects may remain unresolved. |
| J5 Recover a wrong token | [Five scenarios](returns/README.md) exercised trusted foreign tokens, caller staging, revocation, archives, retirement and dust. A [registered upgrade](../upgrade14/returns/README.md) kept three payments with unreadable replies unresolved until the owner reconciled them without another transfer. | Arbitrary transfers into a shared account have no guaranteed owner attribution. |
| J6 Preview | The [trader](trader/README.md) had to choose partial execution explicitly. [Price guards](creator/README.md) rejected an incorrect decimal scale. | Recalculate after a change of signer, pool, fee or scale. |
| J7 Spend unused funds | The [direct trade](trader/evidence.json) debited the amount actually used and credited the output. The wallet rejected resubmission of the stale plan. | Direct credit requires a separate withdrawal for external delivery. |
| J8 Pay from the wallet | Local [DFINITY ICRC ledgers](../registry14/ledgers/README.md) paid 2,992 output and 983 input refund after fees in the partial case. [Refund tests](trader/README.md#automatic-refunds-around-the-transfer-fee) preserved two and three atoms as spendable dust and reserved all four when the fee was three. | A separate fee ledger and some fault cases use a fixture. Each leg settles separately. |
| J9 Open or add liquidity | The [creator handoff](wallet/README.md) minted position 1 in restricted mode. Another owner received 666,201 liquidity against a 661,023 floor after a price move. | Approval, funding and mint can complete separately. |
| J10 Check and claim income | [LP operations](wallet/README.md) covered claim and fee return. The [pool campaign](../owner-activity/regression/evidence.json) includes income calculations. | A claim can finish with an outstanding transfer. |
| J11 Reduce or close | The [wallet](wallet/README.md) reduced liquidity. A [retired position](../catalog14/managed/README.md) delivered 2,997 and 2,996 once. | Keep access to the old pool until both balances and receipts reconcile. |
| J12 Find or transfer | After approval, the [transfer](wallet/README.md) advanced the version once despite a lost reply. [Direct discovery](../../CATALOG14.md) found four holdings including hidden and retired entries. | A preference or cached snapshot cannot prove current ownership. |
| J13 Place and monitor | A [one-sided order](wallet/README.md) locked its position. [Registered upgrades](../upgrade14/orders/README.md) preserved a partially converted position and a full 64-order book. [Worker tests](../registry14/pool/rehearsal/README.md) preserved automatic closure and a single payment. | Execution can consume the owner's next request number. |
| J14 Cancel and close | [Wallet cases](wallet/README.md) covered successful cancellation and execution winning the race. Request 4 invalidated both pending plans. A [registered market](../upgrade14/orders/README.md) settled all 64 cancellations and returned small payouts as credit. | Re-read principal, income, order state and next ID before resubmitting. |
| J15 Create | [Decimal and identity checks](creator/README.md) rejected stale approval. [Handoff](wallet/README.md) recovered a lost activation reply. | Use the [guarded creator](../creator/pricing/README.md) with its [durable journal](../creator/recovery/README.md) for new sessions. The historical adapter retains older limits. |
| J16 Return an unused passcode | [Repricing](creator/evidence.json) preserved the original three atoms after the price became five. A lost accepted return did not credit twice. [Two creators](../creator/recovery/README.md) recovered distinct payments under the same request number. | Manager credit and external payment are distinct. [Terminal withdrawals](../creator/exit-recovery/README.md) kept the fee on a pending payment while a second creator reviewed a new fee. |
| J17 Resume from activity | The [caller payout queue](../payout-queue/README.md) sums reserved outgoing legs per token. Its four installed checks include a lost reply and the three fee boundaries. [Two wallet views](trader/README.md) agreed on a pending withdrawal. Its completion invalidated the old page. [Owner history](../owner-activity/README.md) combines all three ID sequences. | Continue paging under one revision. Retain the original generation and signer. |
| J18 Investigate | [Certified block 5](../registry14/ledgers/README.md) restored 100 once. Nine paid legs matched separate blocks while [198 stayed held](../registry14/owner/evidence.json). | These tests use local trust roots. A missing record alone cannot prove non-payment. |
| J19 Collect revenue | The [18-case campaign](fees/README.md) recovered two lost replies and delivered 1,177 once to governance. The last retired route paid 96 at full capacity. [Separate archived payments](../receipts/revenue/README.md) used the same command number and distinct service receipts on a published ledger module. | A governance credit cannot establish supply reduction. The capacity sweep used one funded claim and 255 empty claims. |
| J20 Export activity | [Reactor](../catalog14/continuity/README.md) confirmed four fills. [Repeated ingestion](market/README.md) counted one fill. A [private export](../registry14/owner/evidence.json) retained an unrelated hold. After [registered maintenance](../upgrade14/connected/README.md), Reactor and a separately polled catalog caught up to ten fills. A full refund in another run stayed out of both public feeds. | Export acknowledgement cannot settle a payment or guarantee durable external storage. |
| J21 Govern and upgrade | [Five pool upgrade paths](../../REGISTRY14.md) passed 20 stages and five protective rollback checks. [Reconnect](../registry14/reconnect/README.md) recovered a change after a lost reply. The later [registered batch rehearsal](../upgrade14/README.md) upgraded six pools, skipped all six on a second pass and preserved a held withdrawal. | No authority was added to batch-edit trusted origins, add or remove pool controllers, or add installer controllers. |
| J22 Retire | [Two funded generations](returns/README.md) lost six replies and rejected each other's receipts. All six payments matched the original amounts. | Keep the old generation available to creditors. Destructive clearance stays disabled. |

## Verify in the prepared local workspace

Review [the runner](recheck.sh), [checksums](SHA256SUMS), [index checker](check.py), [altered-record tests](test_check.py) and the suite scripts first. Use the [pinned tools](../../README.md#run-the-local-pool) and original paths, including the upstream checkout under `/tmp`. The [isolated verification](exact/README.md) needs the local Bubblewrap binary and Linux user namespaces. The default command reads the saved results, verifies all four builds and all five registered pool upgrade paths, reproduces the index and tests changed evidence. The full command also checks the owner, registry and catalog suites and compares the upstream inventory, including historical evidence. Run either command from `rangeswap`.

```sh
bash services/journeys14/recheck.sh
bash services/journeys14/recheck.sh --full
```

For the additional V6 registered upgrade and caller queue, inspect the [upgrade recheck](../upgrade14/renewed/recheck.sh) and [wallet recheck](../payout-queue/recheck.sh) before running them separately.

```sh
bash services/upgrade14/renewed/recheck.sh
bash services/payout-queue/recheck.sh
```

These commands verify retained evidence and run local controls. For fresh PocketIC executions, use the linked scenario guides. They require the original prepared fixture trees, local tools and installed dependencies. Keep private test journals separate from public summaries. Repeated receipts and expected refusals do not establish exhaustive coverage. The [release blockers](../../IMPLEMENTATION.md#release-blockers) include finite retention, unresolved ledger outcomes, recovery under sustained load, durable backups, client integration and independent review.
