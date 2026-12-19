# T-09 partial paired swap arithmetic

This design fixture checks the [paired consent rule](../../../MULTIDEX.md#c4-trade-and-cancel) and [two funding examples](../../../SAFETY_AND_FAIRNESS.md#2-protect-the-whole-balance-sheet). The [local implementation](../../../exchange/src/spot/route/partial.rs) compares an exact quotient and remainder. This separate reference uses wide products. The [companion model](../NetMinimum.tla) covers selected IC message schedules.

## What must pass

The customer authorized up to S source atoms and the plan sells s. The plan delivers q destination atoms after both fees. A is the absolute minimum and M is the minimum for selling all S. Both customer minima must be positive. Require all three inequalities together.

```text
0 < s ≤ S
q ≥ A
q × S ≥ M × s
```

The least acceptable q is `max(A, ceil(M × s / S))`. Equality passes. One atom less fails. Selling four of ten with A = 4 and M = 5 requires four destination atoms even though the ratio alone needs two. Setting A = 3 and M = 10 instead also requires four, this time because of the ratio. Multiplying both source quantities by the same positive scale and all destination quantities by another preserves the decision.

The [Rust fixture](reference.rs) takes native counts up to 10²⁸. A product can require 187 bits. Split each operand at 64 bits. Each upper part is below 2³⁰, so the low product, both cross products plus carry and upper product plus carry each fit u128. Compare the resulting three u64 limbs from most significant to least significant. Z3 checks the limb bounds, exact reconstruction and order. The differential test also compares both complete products with Python integers. The Python decision uses the rounded-up threshold separately.

## Why two price limits and a balance check fall short

* With a single maker on each leg, selling one SOL at 95 nets 94.905 quote tokens. Buying ICP at 10.50 funds at most 9.02954199 ICP. One more ICP atom costs one more quote atom than available. Both prices meet their independent 5% limits and the requested 9.5 ICP still fails. This example uses E8 prices, six quote decimals, nine SOL decimals, eight ICP decimals and a floored 10 bp fee per taker leg.
* Selling two SOL at 100.10 nets 199.9998 while two ICP at 100 cost 200.20. Using gross proceeds would consume 0.2002 from existing cash and still leave a separate 20 hold intact. The proof checks that spending no more than net proceeds is equivalent to leaving free cash undiminished, assuming an unchanged hold and no other cash transfers.

## Reproduce locally

From this directory use Python 3, Z3 4.15.4 and a locally installed Rust 1.91.1 toolchain. The runner invokes `rustup run 1.91.1 rustc` without installation, even when the exchange sets a different compiler on PATH. It compiles only the standalone reference with overflow checks enabled. It requires a new output directory.

```sh
out=$(mktemp -d)
python3 check.py "$out/run" --check
```

The [summary](summary.json) pins the tools, local proof and test sources, relevant specification paragraphs, generated SMT-LIB queries, deterministic vectors and output. Omitting `--check` writes a candidate summary for review. Each of 12 proof queries requires an unsatisfiable negation and has a satisfiable example. Ten deliberate faults require satisfiable counterexamples. These include discarding a floor, rounding down, saturation, truncation and spending prior cash.

The seed generates cases across all 12 directed pairs of ckBTC, ckETH, ICP and ckSOL, plus broad random operands and explicit boundary cases. Of 17,988 vectors, 11,009 pass, 6,969 fail the guard and ten exceed the operand cap. In 4,118 cases both products exceed u128. Separate zero vectors test each minimum. A one-unit product gap near 10⁵⁶ tests a rejection that saturating multiplication would miss.

The proof uses mathematical integers. Rust correspondence relies on inspection and the differential tests. The comparator assumes that the caller has independently checked partial permission, deadline, price limits and funding. Selecting the smallest sale, proving available liquidity, computing all fills, obtaining consent, atomic settlement and installed behavior are outside this fixture.
