# Exact arithmetic for local USD price indications

This checks the arithmetic in [the exchange price module](../../../exchange/src/prices/math.rs) against a separate [Python rational oracle](corpus.py). The [collection contract](../CONTRACT.md) and [specification §§5.2–5.3](../../../MULTIDEX.md#52-from-source-readings-to-a-mark) cover timing and publication. The source rules come from [the pinned Motoko aggregator](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/lib/PriceFeed.mo#L169-L294) and its [quote-currency handling](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/lib/PriceFeed.mo#L431-L476).

## Reproduce

From the repository root, choose a fresh directory. Use Python 3.11 or later, Z3 4.15.4, rustup with the installed `nightly-2026-10-15` toolchain and the locally cached exchange Candid dependency graph.

```sh
out="$(mktemp -d)"
python3 verification/prices/math/check.py "$out/prices" --check
```

[The runner](check.py) copies the price module byte for byte beside [the native driver](harness.rs) in the output directory. It uses only the exchange's existing `cdk-rsx-candid = 0.10.43` dependency. Cargo runs offline, prunes a copy of the exchange lock and builds with that reduced lock and overflow checks enabled. The runner checks each transitive package's name, version, source and checksum against the exchange lock. It compares all Rust output to the Python answers, then compares the generated summary with [the pinned evidence](summary.json). The output directory retains all SMT queries, answers, input vectors, expected and actual output, the isolated crate and its build products.

Use `--design-only` in place of `--check` to generate the Python corpus and solve just the integer obligations. That mode skips the native comparison and cannot validate the pinned evidence.

## Corpus and decision rules

The [historical generator](../../../reference/oracle.py) supplies 518 rows with its two USD quotes first. Read its slots in order `[0,2,3,1,4,5,6,7]` to restore [the configured source order](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L19275-L19335). Coinbase and CoinGecko use USD, bits 0 and 3. The six remaining slots use USDT metadata, including Kraken. The original Kraken URL requests USD pairs. This exercise retains the source labels and leaves that discrepancy open for any live adapter.

| Cases | What is compared |
| ---: | --- |
| 518 | Remapped historical input vectors with fresh rational expectations |
| 17 | Zero, extreme, invalid and half-atom readings, wide display and the three values around the 10¹⁴ fast-path cutoff |
| 8 | USD-relative divergence, missing precision and saturation at 10¹⁵ bps |
| 6 + 6 | Inclusive 50 bps quality and inclusive 0.5% trim floor, each at two scales and ±1 atom |
| 36 | Corrected MAD boundary at six population sizes, two scales and ±1 atom |
| 256 | Every provider availability mask |
| 1,024 | Seeded broad and clustered high-magnitude inputs, 128 at each population size |
| 221 | XRC rates, powers of ten, zero and extremes of the u64 rate and u32 decimal count |
| 72 | Independent band comparisons at 250, 50 and 300 bps in each direction and ±1 atom |

For all 1,871 primary rows the driver compares the eight `aggregate` fields and requires `gate` to return the same price, quality, count and survivor mask. For XRC it invokes `anchor_e8` and rejects a successful zero result. Band rows compare a checked u128 calculation in the driver with rational arithmetic. They exercise the comparison rules separately from the actor's jump, warning and pending-state transitions.

* A usable E8 primary reading satisfies 0 < x < 10²³. A zero slot has no usable value. The pure helper also ignores out-of-domain entries. Rejecting invalid submissions at ingress is a separate concern.
* Per group and in the pooled sample, let m be the exact median and d the median absolute deviation. At n ≥ 3 retain deviations at most max(m/200, 2 × 1.4826 × c(n) × d). The corrections for n from 3 to 8 are 1.495, 1.363, 1.206, 1.200, 1.140 and 1.129. Recompute the surviving median before truncating the displayed E8 mark. The USD-only override needs three sources, which the two USD slots cannot supply.
* For survivors with median m, the oracle computes sample variance by summing squared differences over unordered pairs and dividing by n(n−1). Scale by 10,000²/m² before taking the square root. Require n ≥ 3 and exact squared dispersion ≤ 2,500. Only the displayed bps are rounded down. Fewer than two readings give zero displayed dispersion.
* Compare the two exact quote medians against USD as denominator. Floor the absolute gap in bps and cap at 10¹⁵. A missing group gives zero. Divergence begins at 101 displayed bps. By contrast, the 250 bps jump and 50 bps confirmation limits compare unrounded differences with the standing and pending price respectively. The 300 bps warning uses ceiling bps relative to the anchor. Each equality stays in band.
* Scale XRC with floor(rate × 10⁸ / 10^decimals). At 28 or more decimal places every u64 rate gives zero. A zero result is unavailable. At zero decimals the largest rate exceeds the primary cap and remains representable.

These expectations implement the specified decimal inequalities. Floating point in the original can place a tie on the other side. For example, 1,990,000,000, 2,000,000,000 and 2,010,000,000 give exactly 50 bps. A one-atom increase in the last reading still displays 50 and fails quality. Three copies of 10,000,200 retain 10,050,201 on the floor boundary. USD 100,000,000 and USDT 101,010,000 give a 101 bps gap. The historical vectors supply inputs only.

## Scope of the proofs

[The integer model](rules.smt2) and the queries in [check.py](check.py) check 11 implications by refuting their negations, 11 concrete satisfying examples under those hypotheses and 12 deliberate faulty alternatives with counterexamples. These are arithmetic subclaims. They assume the correct order statistics, eligible populations, nonnegative variance and integer division or square-root contracts where used.

For n survivors, sum S, sum of squares T and twice the median h, write V = nT − S². The pairwise recurrence accounts for each new reading's squared differences against its predecessors. The squared dispersion is 400,000,000 V / (n(n−1)h²). The narrow calculation fits u128 when every value is at most 10¹⁴. Over the full domain the numerator can exceed u128 but is below 2¹⁸⁸, the denominator is below 2¹⁶¹ and the displayed square root fits u128. The checks also bound median, MAD, gap, anchor and band products.

The differential corpus is finite. Neither the solver nor the corpus proves general Rust equivalence, source authenticity, settlement safety, collection liveness or live XRC behavior. The [state model](../Prices.tla) covers a separate abstraction of collection and publication.
