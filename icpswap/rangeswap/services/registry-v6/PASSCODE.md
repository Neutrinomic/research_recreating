# PasscodeManager coverage on registry V6

The [upstream actor](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/PasscodeManager.mo) exposes eight updates and five queries. V6 combines the wallet and factory in one registry. The [local comparison](review/manager.mjs) exercises the corresponding paths through [wallet funding](../registry/test/wallet.mjs), [two competing creators](../registry/test/rehearse.mjs), a refundable right, a treasury transfer and a full governance review. The [verifier](verify.py) checks the source digest, declaration names, call modes, generated Wire interface and the [original](target/manager.json) and [repeat](target/manager-repeat.json) reports. It does not claim Candid compatibility or identical authority.

| Motoko method | V6 route | Observed behavior and limits |
| --- | --- | --- |
| `deposit` | `move_funds` route 1 | Bob stages 10. The wallet receives 8 after the sweep fee of 2. A transfer to staging alone gives no credit. |
| `depositFrom` | `move_funds` route 2 | Two allowance pulls credit 8 each. The first reply was lost. Alice receives credit only after confirmation and replay adds nothing. |
| `withdraw` | `move_funds` route 3 | One refusal restores the gross. A subsequent payment of 8 delivers 6. Reconciliation of block 2 records that existing transfer. |
| `requestPasscode` | `issue` | Reserve the quoted price in the same commit that records the right. Two owners can compete for one new pair. Successful activation consumes exactly one right. Issuance alone reserves no pool canister. |
| `destoryPasscode` | `return_code` | The source spelling is retained here. The original issue ticket determines the returned price. The test returns one right after a price change, one after another creator wins, and one while treasury payment is pending. |
| `transferValidate` | `transfer_validate` | Governance can preview the 3 earned. The creator cannot approve it. A request for 4 fails despite greater physical holdings. Validation creates no journal event. |
| `transfer` | `transfer_surplus` | A 3-unit spend delivers 1. Its reply is lost. A second submission cannot send it again. The ledger block settles it once through `reconcile_surplus`. |
| `getCycleInfo` | `service_info` | V6 reports registry cycles and creation cost by query. The original update also reported cycles attached to that particular message. No separate manager balance or incoming cycle figure is exposed. |
| `balanceOf` | `wallet` | Each owner reads their own balance and high-water mark. Arbitrary public principal lookup is intentionally excluded. |
| `balances` | `balances` | Only governance sees the two accounts. Both owners receive empty lists. Each owner’s wallet matches the amount reconstructed from the log. |
| `metadata` | `metadata` and `service_info` | The wallet token, governance and price are `ledger`, `governance` and `price`. The combined factory ID is `registry`. The test pins the actual market and manager ledger. |
| `getLogs` | `manager_log` | Governance reads the retained journal by revision. The original public text ring includes messages about attempts. V6 exposes typed committed events and separates admissions from later confirmations. |
| `getVersion` | `service_info` | V6 exposes package `0.1.0` and the registry’s IC version. Use the manifest digest for identity. The package version does not identify a unique build. |

## Independent check of the settled fixture

The [first run](target/manager.log) and [repeat](target/manager-repeat.log) ended at journal revision 34. Each report counted 115 submitted ticks. The test compares account-by-account balances reconstructed from all committed financial events to owner receipts, the governance inventory and the ledger.

- One staged credit of 8 and two allowance credits of 8 total 24. One withdrawal of 8 leaves 16 at the registry.
- Four passcodes at 3 debit 12. Three returns credit 9. The surviving activation earned 3. Available balances total 13 and no right remains refundable.
- A treasury payment of 3 leaves 13 at the registry. The recipient received 1 and the ledger charged 2. The five successful transfers used different blocks, numbered 1, 2, 4, 6 and 7. The ledger ended at height 8.
- During the missing treasury reply the governance reader showed a pending admission without a block. The test waited for verified settlement before reconstructing the final balances. A refused withdrawal, an activation receipt and replayed requests do not create additional payments.

The reconstruction assumes a complete history starting from empty wallets, a settled fixture with no further liabilities and the tested flows only. This test is unsuitable as an operational solvency check on a suffix or a live wallet. The [manager review](README.md) explains how to inspect incomplete history and pending outcomes.
