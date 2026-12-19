# Checking a seller's cumulative proceeds

The exchange can round away less than one quote atom per fill. A receipt can therefore show less gross cash than the filled quantity times the effective limit, even if every trade met that limit. The [local checker](check.py) proves a necessary lower bound that accounts for this rounding.

## What to check

Use the **effective** price on the linked order. A stalled sale can have a higher effective minimum than the one the customer submitted. All cash amounts below are integer ckUSDC atoms, before subtracting the seller's fee. The fee fields record the seller's own fees.

| Symbol | Meaning |
|---|---|
| $F$ | Cumulative filled base atoms |
| $P$ | Effective minimum price in E8 units |
| $D$ | [Native price divisor](../../exchange/src/spot/units.rs) of $10^{10}$ for ckBTC and ICP, $10^{11}$ for ckSOL and $10^{20}$ for ckETH |
| $G_0,T_0$ | Gross cash and taker fee from the initial release receipt |
| $G,T$ | Cumulative gross cash and fee on the same ticket |
| $G_1,T_1$ | Later maker gross $G-G_0$ and maker fee $T-T_0$ |

Require positive $P,D$, nonnegative amounts in both phases, $1000T_0\le G_0$ and $2000T_1\le G_1$. If $F=0$, require zero gross and fees. For $F>0$, require $G>0$ and

$$
M=\min(F,\ \min(127,G_0-999T_0) + G_1-1999T_1)\ \ge 1,
\qquad
\lfloor FP/D\rfloor\le G+M-1.
$$

Use exact integers for products and differences. A valid partial sale can have a zero floor at $P$ and still earn positive gross at a better execution price.

## Why the bound holds

1. Each [execution](../../exchange/src/spot.rs) has integer quantity $q_i\ge1$, price $p_i\ge P$, and positive gross $g_i$. Write $q_i p_i=Dg_i+r_i$ with $0\le r_i<D$. Then $q_iP\le Dg_i+D-1$.
2. The empty prefix has $F=G=N=0$. Appending any valid fill preserves $FP\le DG+N(D-1)$ for $N$ fills. It also preserves $N\le F$, $N\le G$, and equality of all three zero tests. When $F>0$, $N$ is positive, so $FP<D(G+N)$. Integer division gives $\lfloor FP/D\rfloor\le G+N-1$.
3. In a phase with fee divisor $m$, write $g_i=mt_i+s_i$ with $0\le s_i<m$. Since gross is positive, $g_i-(m-1)t_i=t_i+s_i\ge1$. Summing bounds the phase's fill count by its gross minus $(m-1)$ times its fee. The [fee schedule](../../exchange/src/spot/units.rs) uses $m=1000$ for takers and $m=2000$ for makers.
4. The [initial pass](../sweepbounds/README.md) can meet at most 127 counterparties. Later orders can take slices from the same resting ticket across [book compaction](../../exchange/src/spot/query/rollover.rs). Apply the 127 cap only to the initial phase. Combining both phase bounds with $N\le F$ gives $N\le M$.

For example, consider 201 later fills of one base atom at $P=2D-1$, each with gross one and fee zero. Then $\lfloor FP/D\rfloor=401$, $G=201$, and $M=201$. The bound holds with equality. A lifetime cap of 128 would allow only 328 on the right and falsely reject this sale. The same issue occurs with 127 initial fills and 257 later fills. Their combined floor is 767, exactly $384+384-1$.

## Reproduce locally

From the repository root with Python 3 and Z3 4.15.4 on the path, run

~~~sh
python3 -B verification/sellbounds/check.py --check
~~~

The [reviewed report](summary.json) records seven symbolic integer obligations. Each negated claim must be unsatisfiable, each boundary witness satisfiable, and each modified rule refutable at that witness. The runner also checks 2,888 nonempty prefixes across four market profiles, four empty prefixes and 48 invalid receipt examples. The examples include fee thresholds, both fee roles, price improvement, a product larger than 128 bits and hundreds of partial fills. The runner uses local arithmetic and source digests only. Use `--write` to replace the reviewed report after a deliberate update.

The proof assumes the execution, fee and phase rules stated above. Passing the bound alone cannot authenticate a receipt, reconstruct its fills, prove ownership, or establish that a balance was credited. The source digests detect input changes. The symbolic checks do not prove that the Wasm or desk implements those rules.
