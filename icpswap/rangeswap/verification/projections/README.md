# Pool query checks

The [design](proof/Views.tla) covers three positions across two owners and an anonymous visitor. It permits selection, a delayed exit, a return to the book, cancellation, failure, a successful fill and one replacement of a failed order. TLC checked 432 states. Four witnesses show mixed states, disjoint exit histories, failure and a subsequent placement. Four deliberate faults expose a selected order as resting, disclose a foreign exit, reuse an old failure and put the oldest order first after replacement.

The model assumes monotonically increasing IDs and uses them for recency. Time, fees, balances, query encoding and trading arithmetic are outside its scope. It establishes a bounded safety property. It makes no claim that workers eventually complete an order or that an implementation follows every model path.

## Query semantics

- `market_snapshot` provides the configured pool key, token order, current price, fee tier, active liquidity, next user position ID and per-tick cap. The exact raw unit price of token0 in token1 is `price_x192 / 2^192`. Invert this fraction to display the reverse trade. Fetch decimal scales from the named ledgers. Integers wider than 64 bits use least significant words first.
- `quote_for_all` returns code 0 with a full quote, 1 for an invalid amount, 5 with a partial capacity, 6 when trading is unavailable and 7 when there is no executable output. It does not reserve anything. `tick_infos` uses an exclusive signed tick cursor. `tick_bitmaps` groups initialized ticks into signed words of 256 bits. `sum_tick` sums signed liquidity changes across all initialized ticks.
- `position_page` uses an exclusive position ID and a caller-only filter when `mine` is true. It reports separately rounded principal, refreshed LP income and previous fee growth. `range_position` and `range_positions` show stored range liquidity and unallocated fees. Their keys are lower and upper ticks. The seeded fixture has no user position, so it contributes to market liquidity only. Each page of tick, position or range rows is capped at 32.
- `limit_orders` shows resting orders only. Lower orders use descending limits and upper orders use ascending limits, then placement time and order ID in the same direction. `sorted_user_limit_orders` combines the caller's two sides with the newest first. Immutable input amounts follow from the single-sided liquidity at placement. The public `limit_order_queue` shows the pending worker separately from the stack in pop order. Live lists are bounded by the 64 position slots.
- `failed_limit_orders` shows current failures owned by the caller. `order_history` scans at most 32 of the caller's retained requests. Continue after `next` even on an empty page. Each placement appears once. A filled or canceled order links to its exit request and shows whether all transfers settled. A replaced order without a recorded exit retains its placement, with no current state. The live failure list is not a permanent archive.

## Reproduce

Run from the application root with the pinned TLC JAR in `TLC_JAR`, PocketIC in `POCKET_IC_BIN`, the test dependencies installed and the local ledger built. Choose fresh output paths.

```sh
(cd verification/projections && cdk-rsx proof doctor --design-only && cdk-rsx proof check --design-only --out-dir ../../target/projection-check)
cargo test --locked --offline book::projections
cdk-rsx build --features local-fixtures --offline --locked --out-dir target/projection-build
cdk-rsx verify target/projection-build/rangeswap.manifest.json
cdk-rsx test --artifact target/projection-build/rangeswap.manifest.json --scenario test/projections.mjs --output target/projection-run.json
```

The [installed scenario](../../test/projections.mjs) exercises the generated Wire client with separate callers, two Candid ledger peers, public and private pages, a paused worker, replacement and exit settlement. It checks the full live order book and continues after closing the position at a saved cursor. Native tests cover zero-net tick membership and reconstruction of original order amounts through conversion.
