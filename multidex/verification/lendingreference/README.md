# Original vault deposits and LP redemptions

This offline reference checks [the Earn specification](../../MULTIDEX.md#73-value-minting-and-withdrawal-arithmetic) against the original Motoko settlement and staged request code. The key distinction for custody is how much cash is immediately available. A loan can increase reported assets without funding a withdrawal. The [local cash design](../lendingcash/README.md) and [arithmetic checks](../lendingbounds/check.py) are separate work.

## Repeat locally

From the workspace root, with the original Git clone at `/tmp/public-multidex`, run

```sh
python3 -B verification/lendingreference/replay.py --check | cmp - verification/lendingreference/replay.json
```

[The runner](replay.py) reads commit `087d668bfece20ccdc0646e284c55848b8d407ec` with Git replacement objects and lazy fetches disabled. Use `--upstream PATH` for another local clone. It uses cached Motoko 1.9.0 and core 2.5.0 under the Mops cache, with overrides `MOC` and `MOTOKO_CORE`. Node 24 runs the [local WASI program](run-wasi.mjs) without preopened files. Scratch compiler outputs live in a temporary directory. No canister, public endpoint, ledger or network access is required.

[The receipt](replay.json) pins the actor, library modules, compiler version, core source digest, slice ranges, generated program, runner inputs and printed output. It stores 78 observations across 16 independent groups. [Expected balances](scenarios.py) are specified separately, using exact integer amounts. The locally compiled Motoko program produces all 78 rows. The Motoko interpreter independently repeats the 76 ordinary rows. The 5,001-pool group runs in compiled mode only. Each of 30 altered scratch programs must match its original prefix and then differ at the predicted field with the predicted value. A crash or missing row fails the check. The scan control deliberately includes one more row to distinguish where the original computation stops.

## Findings for custody

All figures below use original units. ICPUSD, BTC and LP have 100,000,000 atoms per unit. The fixture marks BTC at 100 ICPUSD. These values do not set a conversion rate for a six-decimal ICRC token.

| Trace in the receipt | Observed behavior |
|---|---|
| `cash`, `wallet` | First mint needs 1,000. The next 100 of an all-cash vault mints 90 at unchanged pre-deposit value per share. Cost basis increases by the full 100. Separate cash and BTC reservations reduce available amounts. Spending every free atom of a contributed token passes the later minimum. |
| `basket`, `restart` | Depositing 5 BTC and 500 cash mints 1,000 LP. A one-atom burn paying nothing fails. Reserving either required vault leg stops the exit. A full burn pays 4.98 BTC and 498 cash. The remaining 0.02 BTC and 2 cash go to treasury. On restart, 3 cash covers insurance arrears before 2 goes to treasury. A reserved BTC leg survives that sweep. |
| `concentration`, `dust` | Exactly 5/16 BTC weight passes and one more base atom fails. Both deposit legs return if issuance rounds to zero. |
| `stage`, `expiry`, `history` | Pending requests reserve tokens or shares. One deposit and one burn may coexist. An equal-time dispatch does not release a request. Price jumps hold it. A quote-only ETH deposit in a vault holding BTC needs both markets. Owner cancellation waits three seconds and respects a live fetch. Rearming starts at 15 seconds. Expiry at 300 seconds wins over a fresh dispatch. The owner sees the newest eight of ten cancellations. |
| `marks` | A held mark older than 60 seconds blocks minting. At exactly 60 seconds the next economic guard decides. The stale mark blocks redemption when loan value matters. With NAV equal to holdings the supplemental stale-price check is skipped. |
| `payment`, `loss` | A real BorrowEngine borrow moves 200 of 1,000 cash from vault to borrower. The next borrow sees a cap of 400 total against 800 remaining. Of Alice's 100 LP, 80 can burn for 79.68 cash. One additional LP atom would exceed her cap. Her remaining 20 lock. A cash repayment of 100 restores 9.99999999 immediately burnable LP. A write-off of the same size restores zero. Once no debt remains, the lock clears in both paths at different NAVs. |

### Preserve existing holders when supply is small

The `offset` and `stagedOffset` traces repeat the same decisions through the settlement helpers and the original staged API. Alice deposits 1,000 and burns 999. Her one remaining LP is backed by 4.996 cash. Bo then deposits 10. After the 10% entry discount the virtual offset gives him 3.00200133 shares. Redeeming those shares pays 11.20387930 after the exit fee, leaving Alice 3.79212070. No price movement, external payment or outstanding loan explains that redistribution.

A positive issuance alone is insufficient. Require an exact lower bound on incumbent value per share. For positive pre-deposit supply S and NAV N, gross received V and issuance m, require `m × N ≤ V × S`. The custody implementation can enforce the stronger discounted-value bound. An empty vault needs a separate genesis rule.

### Validate before any transfer

The synthetic `zeroNav` state sets 1,000 arrears against 1,000 holdings and 1,000 outstanding LP. A staged deposit of 1 BTC and 10 cash receives a cancellation for unavailable valuation. The source checks this condition after moving both legs. The depositor ends with zero of both assets and no shares. This demonstrates the ordering under a constructed balance sheet. The fixture does not establish that normal operations can create this starting state. Require the whole decision to fail atomically, including balances, basis, fees, lock changes and issuance.

### A partial risk scan changes the withdrawal quote

The `scan` fixture builds the full original registry size for this boundary. It makes 5,001 rows nonempty, issues a 200 cash loan to the last row and synthetically removes its collateral. With insurance cash 30, the 5,000-row loss scan omits that row while total outstanding debt includes it. Holdings are 800, reserve is zero and NAV is 1,000. Emptying the first row by removing one atom moves the final debt inside the scan. Gross loss becomes 200, reserve 170 and NAV 830. Require complete, same-revision coverage of the loan population before pricing shares. The scan is a numerical boundary check, separate from a feasible canister instruction budget or a live loss sequence.

## Scope of the extraction

[The fixture](fixture.mo.in) includes the original actor's share accounting, hold checks, valuation, provisioning, lock settlement, mint, burn and staged methods. It retains the original Accounts, AMM, BorrowEngine, MarginEngine, MarginPools, VaultMath, VaultLock, Types, Fixed and SafeMath modules. The runner removes actor-only qualifiers and initialization from extracted methods. It supplies test principals, maps and a deterministic clock, marks and dispatch stamps. Trusted calls stand in for ingress. Event emission is counted, dust folding is disabled and no orders need revalidation. There are no soft holds in the borrower fixture. Display formatting, logging and user version tracking are outside the check.

Some groups seed balances or shares directly. The write-off group calls the original loan write-off and lock settlement helpers without simulating liquidation. The scan assigns synthetic pool metadata directly. Neither group tests admission or liquidation. The fresh dispatch tests feed stamps rather than running an oracle. These observations document original economics and acceptance boundaries. They provide no implementation proof for the RSX exchange.

For the [acceptance register](../../MULTIDEX.md#76-proposed-rsx-acceptance-checks), E-01 still needs a held ETH leg with late delivery and duplicate cancellation against the exchange. This fixture uses the opposite market pairing and a separate expiry case. E-02 still needs a customer preview comparison and an installed rollback check. E-03 still needs a multi-owner solvency argument across arbitrary settlements. Retain all three as partial until those checks and the corresponding installed user journeys pass.
