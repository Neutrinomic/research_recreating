# L0 fill arithmetic

From the app root, run the following with CDK RSX CLI 0.1.5, Python 3.11+ and Z3 4.15.4 (64-bit). Use a new output directory each time.

```sh
python3 proof/arithmetic/check.py target/fill-arithmetic
```

The portable `model induct` check applies to arbitrary finite histories in [Settlement.smt2](Settlement.smt2). It uses unbounded mathematical integers in atomic units of 10⁻⁸. A single buyer and seller start with arbitrary nonnegative spendable quote and base balances respectively. Every fill attempt specifies quantity, gross quote and whether the buyer takes. Both sides are L0. The order engine supplies gross quote after rounding down the price product.

The check requires nonnegative balances, conservation of both tokens, exact per-fill debits and credits, and an unchanged book on insufficient funds, nonpositive cost or nonpositive quantity. A second calculation uses simplified rates of 1/1000 for the taker and 1/2000 for the maker. The solver checks that every integer input has a successor and that every permitted result matches this calculation.

The 14 obligations include the [worked fill](../../../MULTIDEX.md#12-follow-one-trade-through-the-exchange), a buyer one atomic unit short, a seller taking liquidity and two consecutive [C-01 fills](../../../MULTIDEX.md#86-acceptance-checks). For the two fills together, the vault receives 1,500,000 and the treasury receives 1,500,002 atomic ICPUSD units.

The control rounds the vault share up. Total balances still reconcile. The runner requires exactly three failures in the control report, covering the reference successor, exact allocation and the two-fill example. Inspect `settlement/result.json` and `control/result.json` in the output directory for solver obligations and links to witnesses.

The model assumes atomic local writes and spendable balances after holds are released. Matching eligibility, cost calculation, reservations, authentication, machine overflow, host behavior and implementation equivalence require separate verification.
