# T-09 choosing a partial two-leg swap

[Sizing.tla](Sizing.tla) checks the selection step before the [net-output decision](../netminimum/README.md). With maximum source quantity `Q`, choose the largest destination quantity the current funded book can deliver. Among plans with that output, sell the smallest source quantity that covers the purchase including its fees. Check the reviewed minima only after making that choice.

## The candidate walk

Each fixture has integer quantities. A price `p` is quote atoms per 100 base atoms in this scaled example. The gross per execution is `floor(q × p / 100)`. A positive quantity with zero gross cannot trade. Every slice charges the taker `floor(gross / 1000)` and the maker `floor(gross / 2000)`. The vault gets half their sum rounded down. The treasury receives the rest.

1. Filter out expired, unfunded and out-of-limit makers. Sort bids from high to low and asks from low to high. Lower immutable acceptance ID wins equal-price ties. An eligible order owned by the taker stops that leg. The earlier external prefix remains available. No plan may skip the own order to reach a later maker.
2. Walk source bids up to `Q` to determine maximum available **net** cash. Existing quote balances, order holds and withdrawal locks cannot fund the purchase.
3. Walk destination asks using actual gross plus the taker fee. Take every affordable whole maker. If the next whole maker is too expensive, choose the largest positive affordable quantity with nonzero gross and stop. With remaining budget `b`, the maximum gross is `floor((1000 × (b + 1) − 1) / 1001)`. The largest quantity at gross at most `g` is `floor(((g + 1) × 100 − 1) / p)`.
4. Walk source bids again for the actual purchase cost. For a positive remaining need `L`, the smallest gross that will net at least that much is `floor(1000 × (L − 1) / 999) + 1`. Its minimum source quantity is `ceil(g × 100 / p)`. Trim even when the last full bid nets exactly the required amount. Several quantities can cost the same.
5. Require both quantities to be positive and `destination ≥ absoluteMinimum` and `destination × Q ≥ fullSizeMinimum × sold`. An admitted failure records a killed result without any trade. Do not retry with a smaller plan, sell into cash alone or debit old cash. Any positive surplus stays in the customer's free quote balance.

The [partial two-leg implementation](../../exchange/src/spot/route/partial.rs) follows this rule. It stops before an own maker and may settle the eligible external prefix. The [direct-swap rule](../direct/README.md) kills the entire proposal when it encounters an own order. A ticket must identify which rule the customer approved.

## Independent comparison

The reference enumerates every possible source size from 1 to `Q` and every destination size from 1 to total ask depth. For each size it computes how much belongs to each raw maker slot by summing the quantities that must execute ahead of it. It rejects missing depth, any own-maker consumption and every zero-gross slice. It forms the Cartesian product of both sets of prefixes and filters by actual funding. Among the survivors it selects the largest purchase and then the smallest sale. This calculation uses no candidate sorting, walk, inverse or fee function.

The invariant compares even a plan that later fails the customer minima. It checks per-maker quantities, gross, both fees and the vault share. For a paid plan it also checks both maker sides and the taker separately, conservation by asset, untouched reservations and zero modeled ledger sends.

| Fixture | Decision |
|---|---|
| Two equal bids at 200, two equal asks at 100 | Sell 2 for 4. The first bid supplies all 2 and the first ask supplies 3 before the next supplies 1. |
| Source maker offers 5 at 50, purchase costs 2 | Sell 4 because both 4 and 5 net 2. |
| Available cash 2, ask offers 5 at 75 | Buy 3 because its gross is 2. Four would cost 3. |
| A source bid at 300, then an own bid, then further depth | Sell only the first atom and receive 3. Never walk around the own bid. |
| A single source atom at price 50 grosses zero | No sale or purchase. |
| Source maximum 3, absolute minimum 1 and full-size minimum 3 | Selling 3 buys 2 and fails the rate. Selling 1 could buy 1 and pass. The selected swap is still killed. |

## Run locally

Use CDK RSX 0.1.5, Java and the pinned TLA+ tools 1.7.4 JAR. The runner defaults to `multidex/target/tools/tla2tools.jar` and accepts `TLC_JAR`. From the workspace root use a fresh directory.

```sh
out=$(mktemp -d)
python3 -B verification/sizing/check.py "$out/sizing" --check
```

[The runner](check.py) verifies the IC target, ICClock, ICIngress, ICRules and Rechain inputs, complete state search, reachable outcomes and deliberate violations. [The reviewed summary](summary.json) records 52 states from 25 fixtures, 27 witnesses and 24 detected faults. An IC update sees one time value. The two legs settle in the same recorded decision. Traps after dispatch leave neither economic changes nor a journal suffix. Rechain replay must reconstruct the owner image.

The exhaustive comparison is confined to these books. They contain at most three rows per side and at most five authorized source atoms. Each active maker is assumed funded for its eligible size. Model state tracks consumed quantities by ID and aggregates the two maker accounts by side. There is one attempt, a disarmed maker timer and no later reuse of the book. Separate checks cover [reply loss, edits and replay](../netminimum/README.md). Unbounded depth, overflow-safe native arithmetic, full book updates, client consent and equivalence to installed code remain outside this model.
