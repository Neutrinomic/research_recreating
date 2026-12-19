# Public candles, tape and grouped depth

[Market.tla](Market.tla) checks the [market history contract](../../MULTIDEX.md#market-and-account-history) and the spot-market portion of D-08 in the [journey register](../../coverage/cases.tsv). It models an ordinary IC query, a competing update, a second query and a delayed browser response. The corresponding implementation lives in [the market query](../../exchange/src/spot/query/market.rs) and [the book query](../../exchange/src/spot/query.rs).

## Which trades belong to one view?

The first market has trades 1, 3, 4 and 5. Trade 2 belongs to another market. The first page carries IDs 1, 3 and 4. Use the last returned ID as the next cursor and the high-water ID as the bound. A new trade 6 between calls must stay out of the first view. If it committed before the first read, it must appear exactly once. An invalid, foreign or reversed cursor pair must fail.

ICIngress admits the competing update. Rechain records its execution and checks replay. ICRules commits that proposed image only when the turn fits. ICQuery gives each ordinary read a separate snapshot. The model scales the first page to three prints and the candle window to two occupied buckets. The actor allows a maximum of 100 of each.

Trades at the same time retain their commit order. Buckets start at an integer multiple of the requested interval. A print at 60 seconds starts a new minute. The fixture uses tenths of a base token and whole quote ticks. Its exact first market gives these results.

| One-minute bucket in seconds | Open | High | Low | Close | Base atoms |
|---|---:|---:|---:|---:|---:|
| 0 | 101 | 103 | 101 | 103 | 9 |
| 60 | 97 | 102 | 97 | 102 | 11 |
| 86,400, if trade 6 committed | 96 | 96 | 96 | 96 | 5 |

At 86,459 seconds the first four market prints contribute 198 quote atoms after rounding each slice. At 86,460 the two prints at 59 seconds leave the rolling window and 107 remain. Trade 6 contributes 48 if included. The high-water ID pins the trades. The opening quote and 24-hour volume also depend on time. Use the first page’s metrics throughout one displayed view.

## What can the desk show?

- Require the selected asset, interval, caller scope and current generation. A fresh request retires prior responses even on a return to the same selection. An older success or failure cannot replace the new display. Reject a mismatched asset or interval. Only public trade fields belong on the tape.
- Group bids down and asks up in exact integer price ticks. Sum actual quantities, show the range of real prices and copy its best actual price. Keep the spread at the exact best ask minus the exact best bid. The fixture checks widths 1, 5, 20 and 200, including the case where a bid group edge rounds to zero. That edge is never an order price.
- A failed read yields an unavailable panel. A successful empty market has no candles or prints. A quiet market can have a last trade and zero 24-hour volume.

## Local verification

From the workspace root use a fresh output directory with CDK RSX 0.1.5 and the pinned TLA+ tools JAR. The default JAR is under `multidex/target/tools`. To select another copy, set `TLC_JAR` to its absolute path.

```bash
python3 verification/market/check.py /tmp/market-evidence --check
```

The [runner](check.py) invokes `cdk-rsx model check --target ic` with [Market.cfg](Market.cfg), checks SDK digests, compares trace steps with raw TLC logs and compares the output with the [reviewed summary](summary.json). The bounded check covers 316 states, 17 witnesses and 22 deliberate faults. Inspect `none/NeverPinned.log` for the append between pages, `none/NeverABA.log` for a return to the original market, `none/NeverLateError.log` for a stale failure, and `copy/Safety.log` for the incorrect group price.

The model has one concurrent update, two query pages, one competing view and two interval sizes. It assumes correct immutable committed fills, oldest-first paging, nondecreasing query time, locally available snapshots and an accurate fixture for each receipt. Query failures and late replies are modeled. This bounded check cannot establish freshness across replicas, query authentication, unbounded pagination, graphical accuracy, keyboard accessibility or correspondence to every Rust and JavaScript path. The historical liquidation heatmap and oracle-based products are outside this model.
