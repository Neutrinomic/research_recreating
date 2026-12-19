# D-21 direct swap arithmetic

The [reviewed results](summary.json) cover 22 integer lemmas, 28 satisfiable examples and 15 deliberately incorrect calculations. The [runner](check.py) sends independent queries to Z3 4.15.4 using the [shared definitions](rules.smt2). Each proof requires `unsat` for its hypotheses and the negation of its conclusion. Each proof also has a `sat` example satisfying its hypotheses and conclusion. Each fault control needs a `sat` example of a specific failure. A timeout, solver error or unknown result fails the run.

Run locally from this directory with Python 3 and the standalone Z3 executable. Each output directory must be new.

```sh
out=$(mktemp -d)
python3 check.py "$out/first" --check
python3 check.py "$out/second" --check
cmp "$out/first/summary.json" "$out/second/summary.json"
```

Each run saves the generated SMT-LIB queries, raw answers and a deterministic summary. The check compares bytes, including SHA-256 digests of the runner, shared definitions, generated queries and four Rust input files. Omit `--check` to inspect new results when reviewing a source change.

## What the buyer can spend

The [asset scales](../../../exchange/src/state.rs#L12) use six quote decimals and an E8 price. For a base with `e` decimals the divisor `D = 10^(e+2)` is 10¹⁰ for ckBTC and ICP, 10¹¹ for ckSOL and 10²⁰ for ckETH. Assume nonnegative quantities and a strictly positive price `p`. All fees and cash amounts below are in quote atoms.

1. For available budget `b`, let `G = floor(1000b / 1001)`. The largest gross whose gross plus rounded-up taker fee fits is G. The actual debit on gross `x` is `d(x) = x + floor(x / 1000)`. Therefore `0 ≤ b − d(G) ≤ 1`.
2. The [sizing rule](../../../exchange/src/spot/units.rs#L63) gives `q = floor(GD / p)`. Euclidean division gives `v = qp ≤ GD < v + p`. The three scale-specific proofs quantify over every v in this interval. Even the buy hold on q, using a rounded-up gross and fee, fits. The hold on q + 1 exceeds b. This proves maximality **under the hold rule**. A whole maker can still fit under actual fees. For example, gross 999 costs 999 and would reserve 1,000.
3. The [walk](../../../exchange/src/spot/route/direct.rs#L142) first tests the whole slice's actual debit. If it exceeds the remaining budget, q is strictly smaller than that quantity. When this final reduced slice trades, `x = floor(v / D)` and `0 ≤ G − x ≤ H = ceil(p / D)`. The resulting **unspent cash is at most `1 + H + ceil(H / 1000)`**. For b = 1,002 and p = 0.51D, q = 1,960, gross is 999 and the three-atom bound is attained. This bound applies only to the reduced final slice. Exhausted liquidity, a killed request and price improvement on a fixed target can leave more.
4. The remaining-funds lemma starts with the free balance at least as large as the approved budget. Each accepted debit reduces the current remainder and increases cumulative spend by exactly that amount. This preserves a nonnegative remainder without drawing on holds. For a resting bid, the earlier rounded hold covers the newly rounded remainder plus the executed gross and even the higher taker fee.

## Slicing, minimum output and settlement

For an exact buy at cap C, size the target once at C. After N base atoms, let A be accumulated floored gross and F accumulated per-slice taker fees. The empty prefix has `AD ≤ NC` and `1000F ≤ A`. The append proof preserves both for each positive slice at a price no higher than C. Every prefix with N at most the target therefore has `A + F ≤ b`. Induction on the number of eligible slices gives the result for any finite walk. This assumes the offered slices exist and have positive gross. It gives no assurance that a particular book can fill the target.

The [acceptance test](../../../exchange/src/spot/route/direct.rs#L215) checks a positive minimum against acquired base for buys and `A − F` for sales. On sales the latter is at least `A − floor(A / 1000)`. A 5,981 gross sale with 4 in fees misses a 5,978 minimum. The modeled guard excludes a self-cross and excludes a short fill when exact execution is required.

Each [fill](../../../exchange/src/spot/units.rs#L92) charges `floor(x / 2000)` to its maker and `floor(x / 1000)` to its taker. Vault and treasury credits sum to both fees, with the extra atom going to treasury for an odd sum. The buyer's debit equals the seller's net plus these credits for either taker side. Aggregating gross before rounding fees or splitting one combined fee pot can change the outcome. The controls supply examples of both errors.

## Machine range and limits

The [scaled multiplication](../../../exchange/src/spot/units.rs#L9) checks its divisor and tries the direct product. The proof assumes a positive divisor. For the slow path write `a = dh + x` and maintain `an = dq + r` for the processed multiplier prefix n, starting at zero. Processing bit b replaces n with `2n + b`. Reducing `2r + bx` gives carry c and remainder z. The new quotient `2q + bh + c` and z satisfy the same identity.

* With `U = 2^128 − 1` and `d ≤ floor(U / 3)`, the intermediate remainder sum fits. For larger divisors the two conditional subtractions implement reduced addition without overflow. The combined carry can reach two. The equality case `r = d − x` requires a carry.
* The quotient is nondecreasing. All three checked quotient operations succeed exactly when the next mathematical quotient fits. Consequently a prefix overflow cannot precede a fitting final quotient. The final quotient fits exactly when the product is less than `(U + 1)d`. Separate witnesses cover an overflowing product with fitting quotient, a full-width E8 divisor and an oversized inverse result.
* The addition bounds assume input at most 10²⁸, [at most 128 maker slots](../../../exchange/src/spot.rs#L16) and at most 10²⁸ gross per maker. They cover the sizing multiplier, fee additions, hold rounding and leg accumulators. The implementation must still enforce admission, output limits and checked state updates.

These are mathematical subclaims about a hand-written model. The link to the Rust branches is by inspection. Source hashes detect edits. They cannot establish equivalence to compiled code. The proof assumes the bit loop visits the multiplier's digits in order and the matching layer supplies the stated bounds, ordering and nonzero-gross checks. The [separate transition model](../README.md) addresses selected message schedules, state changes and replay behavior.
