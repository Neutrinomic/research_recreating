# Replaying the original limit price guard

The [integer formula](../model/boundaries.py) matched all **1,514 positive-mark observations** from the original Motoko guard. Both buys and sells were checked over 14 positive marks in E8 ticks, including a one-tick mark, the $12.34 example and cases near the largest unsigned 128-bit integer. The original guard also passed ten cases with a missing pool or zero mark. The [proposed custody design](../model/README.md) would stop a replacement before cancellation without a usable mark.

At a mark of 1,001 ticks, a bid at 1,052 passes with only an ask at 1,053. Adding an ask at 1,052 triggers the 5% refusal. The refusal persists through a partial fill of that ask and clears on a full fill or cancellation. The mirrored ask case behaves the same way. **A bid at the mark passes even against an ask of 11 ticks.** The guard checks the submitted limit. Any protection on actual fill prices needs separate evidence.

## Offline check

Run from the workspace root with the local checkout, cached Motoko compiler 1.9.0 and core 2.5.0. Use `--upstream PATH`, `MOC` and `MOTOKO_CORE` for alternative local paths.

```bash
python3 -B verification/priceadmission/motoko/replay.py --check
```

[The runner](replay.py) checks local files against Git revision `087d668bfece20ccdc0646e284c55848b8d407ec` in `/tmp/public-multidex`. It copies the [original constants and functions](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L13900-L13970) and the original mark formatter into a [temporary program](fixture.mo.in), removing the actor-only `transient` qualifier from two constants. It runs the unmodified AMM, OrderBook, Types, Fixed and SafeMath modules using `moc -r`. No network, canister or ledger is involved.

[The retained result](replay.json) binds the sources, input generator, compiler version, library digest, generated program and output. It includes 1,508 individual samples and 16 observations during book changes. Each checks both the best opposite price and the decision. There were 936 positive-mark passes, 304 crossing-price refusals, 155 high and 119 low refusals, plus the ten bypasses. Ten deliberate changes to the guard each had to produce the predicted different result.

This is evidence for the [reference predicate](../REFERENCE.md) only. The fixture supplies marks and resting orders directly. It skips actor authorization, funding, staging, matching, settlement and the RSX implementation. It leaves v13 coverage and release qualification unchanged.
