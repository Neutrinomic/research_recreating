# T-09 sizing for a partial paired swap

The [implementation contract](../../paired/CONTRACT.md) gives the destination quantity first priority. Use the maximum authorized sale to determine a budget, choose the largest affordable destination prefix up to 10²⁸ atoms, then sell the smallest source prefix that can pay for that purchase. The [separate minimum checks](../../netminimum/math/README.md) apply to that chosen plan. A missed minimum kills the pair. Searching for a smaller plan at a better rate would change the authorization.

## Exact integer boundaries

Let p be the positive maker price in E8 and D be 10 raised to the base token's decimals plus two. A slice of n base atoms has gross `g = floor(np/D)` in ckUSDC atoms. Each maker contributes at most one slice. Taker fees are `floor(g/1000)` per slice.

| Last slice | Gross boundary | Quantity boundary |
|---|---|---|
| Buy with B quote atoms available | `G = B − floor((B+1)/1001)` | `q = ceil((G+1)D/p) − 1` |
| Sell for R more quote atoms, R > 0 | `H = R + floor((R−1)/999)` | `s = ceil(HD/p)` |

For a buy, `g + floor(g/1000) ≤ B` exactly when `g ≤ G`. This is the strict upper bound `np < (G+1)D`. For a sale, `g − floor(g/1000) ≥ R` exactly when `g ≥ H`, or `np ≥ HD`. The two price inequalities explain the different rounding directions.

* **Fee plateau.** At p = D, selling 999 or 1,000 atoms nets 999. If the purchase needs 999, trim the maker even when its full net exactly equals the need. A 1,000 budget buys only 999 because buying 1,000 would cost 1,001.
* **Sale residual.** The final sale overshoots H by less than `ceil(p/D)` quote atoms. Its net overshoot cannot be larger. A funded positive plan therefore has `0 ≤ residual < ceil(p/D)` at its last source price. The residual goes back to free quote. The planner has no input for preexisting cash.
* **Worked price limits.** With one SOL authorized at 95 and ICP at 10.50 the budget is 94,905,000 quote atoms. A maximum 902,954,199 ICP atoms costs that amount. Selling just 999,999,990 SOL atoms supplies it. Selling the remaining ten atoms would collect another gross atom and pay another fee atom. This candidate still fails a 9.5 ICP minimum.

## Prefix and range assumptions

The [Rust reference](reference.rs) sorts live funded bids high to low and asks low to high, breaking ties by earlier acceptance ID. Prior fills reduce available size. The walk skips exhausted rows and stops at an own order, a price violation or a zero-gross candidate. No positive quantity trades for zero gross. A reduced terminal slice ends its walk. A resulting zero-value maker tail is releasable dust and cannot justify skipping to another maker within that plan.

Gross, net proceeds and debit are nondecreasing along each fixed prefix. Thus the maximum sale supplies an upper bound on the cash available to every permissible purchase. Each full ask consumes its actual debit if affordable. At the first unaffordable ask the buy boundary admits the last affordable quantity. At the first bid that covers remaining need the sale boundary finds the first sufficient quantity. These arguments assume no repricing or splitting within the walk and no previous customer cash, holds or unsent withdrawals counted as proceeds.

The [SMT definitions](rules.smt2) use mathematical integers. The reference checks the full candidate before inverse sizing. A required inverse then has its rounded quotient bounded by the maker's available quantity. An unnecessary inverse at a very small price could exceed u128. When a product exceeds u128, the reference accumulates quotient and remainder by binary digits. The carry lemmas verify two reduced additions and the checked quotient recurrence. They cover a full-width price divisor. Quote accumulation assumes at most 128 rows and at most 10²⁸ gross per admitted maker.

## Local checks

Use Python 3, Z3 4.15.4 and a locally installed Rust 1.91.1. The [runner](check.py) invokes `rustup run 1.91.1 rustc` with overflow checks enabled. It builds only this reference. Run from this directory with a fresh output path.

```sh
out=$(mktemp -d)
python3 check.py "$out/run" --check
```

The [summary](summary.json) pins the tools and hashes of the four local proof and test sources, generated queries, input vectors and expected outputs. Each of 17 proof queries requires an unsatisfiable negation and a satisfiable example. Fourteen intentionally faulty arithmetic variants require satisfiable counterexamples. A timeout, unknown answer, differing result or changed hash fails the check. Omit `--check` to produce a candidate summary for review.

The [independent Python oracle](vectors.py) uses unbounded integers. In 1,152 small books it enumerates all feasible pairs of prefixes and maximizes `(destination, −source)`. In 1,152 larger books across all twelve directed asset pairs it searches total quantities using monotonicity. Eighteen directed fixtures include both sides of fee plateaus, price ties, prior fills, own orders, dust, the cumulative destination cap and wide products. Four invalid inputs require refusal. The comparisons include maker IDs, sizes, gross, taker fees, dust, both totals and residual for 2,326 vectors.

This is design evidence. The solver checks arithmetic subclaims. Inspection and differential tests connect them to the standalone reference. These checks do not prove Rust translation, the full book selection algorithm for all possible states, eligibility, maker settlement, the combined consent decision or installed behavior.
