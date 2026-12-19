# D-21 direct swaps with a protected spend budget

[Direct.tla](Direct.tla) models the one-message custody decision in [the Rust direct-swap planner](../../exchange/src/spot/route/direct.rs). The buyer authorizes a maximum ckUSDC debit, a price cap and a positive minimum base output. The seller authorizes a base amount, a price floor and a positive minimum net ckUSDC output. Only explicit partial-sale permission allows a smaller execution. Each successful or killed request receives one terminal ticket under the original key. A zero minimum, expired command or insufficient free funds results in admission refusal without a ticket. The customer needs the entire authorized input free, even when less liquidity remains.

## Reference rules and custody choices

The [pinned non-FOK test](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/tests/test_swap_direct_budget.sh) walks 50 ICP at 5.00 followed by 300 at 5.08. Price improvement should let the buyer convert nearly the full 1,000 budget. Applying the same cap sizing as FOK would leave a large unspent balance. The [pinned FOK test](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/tests/test_swap_quote_budget.sh) walks 50 ICP at 5 and 150 at 6. The FOK quantity is fixed using the maximum price of 6.25, so a full execution can leave cash unused.

The [reference implementation](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L17627-L17665) stages orders, prices partial quantity at an anchor, applies the trader's earned fee rate and discloses an effective budget when another reservation reduces spendable funds. The [custody contract](../../MULTIDEX.md#c4-trade-and-cancel) uses funded continuous matching and fixed fees. This model checks one synchronous walk with no oracle anchor. Insufficient free funds require renewed approval for a different amount. Holds and withdrawal locks never contribute to the budget. The custody design also requires a reviewed minimum output.

## Scaled fixture

The [native arithmetic tests](amounts.test.mjs) compare these examples to the desk's integer pricing function. Run `node --test verification/direct/amounts.test.mjs` from the workspace root. Two successive floors conservatively size the final slice. For example, 1,899 remaining atoms buy 3,719 at 51 under this rule. Another policy could pay 1,899 for 3,723. The modeled minimum of 13,720 therefore rejects this walk even though a different sizing rule could satisfy it.

All balances are integers. The fixture expresses prices as quote atoms per **100 scaled base atoms** to keep multiplications small. This is a reduced example. Actual ledgers have separate native scales. The fee rates retain the custody values of 10 bps taker and 5 bps maker. Floor each fill's gross, both fees separately and half their sum to the vault. The treasury receives the rest.

For a buy, take the best ask first and break equal-price ties by arrival ID. A whole maker quantity that fits the remaining authorization is executable at its own price. If a slice would exceed remaining budget `b`, compute `floor(floor(b × 1000 / 1001) × 100 / price)` and stop after this reduced slice. An exact buy fixes its quantity by applying the same double floor once to the original budget and price cap. A zero-gross tail cannot receive free base. An exact shortfall or missed minimum kills the entire plan. A sale descends through eligible bids and checks proceeds after all taker fees. A partial sale ends at the floor or the last available bid. It leaves unsold base free. An exact sale requires every input atom to execute.

The fixture places maker 3 before maker 2 in storage. At the same price maker 2 must still fill first. A separate earlier maker 1 has a worse price. A competing cancellation can remove that maker or the full book between review and execution.

| Input | Ordered slices as quantity at price | Taker result | Maker 1 remaining |
|---|---|---|---:|
| Budget 6,903, cap 62, minimum 13,719 | 2,500 at 50, 7,500 at 50, 3,719 at 51 | Spends 6,901 and receives 13,719 | 26,281 |
| Same budget and cap, exact buy, minimum 9,500 | 2,500 at 50, 7,500 at 50, 1,122 at 51 | Spends 5,576 and receives 11,122 | 28,878 |
| Maker 1 cancels, minimum 9,500, partial allowed | 2,500 at 50, 7,500 at 50 | Spends 5,004 and receives 10,000 | Removed |
| Maker 1 cancels, exact buy | None | Killed with the other makers unchanged | Removed |
| Sell 12,003, floor 48, minimum 5,977 | 2,500 at 50, 7,500 at 50, 2,003 at 49 | Receives 5,977 net | 27,997 |
| Maker 1 cancels, sell up to 12,003, minimum 4,996 | 2,500 at 50, 7,500 at 50 | Receives 4,996 net and retains 2,003 unsold | Removed |
| Same partial sale, minimum 4,997 | None | Killed with the other makers unchanged | Removed |
| Budget 6,903, final ask exactly at cap 62 | 2,500 at 50, 7,500 at 50, 3,059 at 62 | Spends 6,901 and receives 13,059 | 26,941 |
| Sell 12,003, final bid exactly at floor 48 | 2,500 at 50, 7,500 at 50, 2,003 at 48 | Receives 5,957 net | 27,997 |

The buy's 13,720 minimum and the sale's 5,978 minimum each fail by one atom. The dust case uses budget 6,208 at cap 62, targeting 10,001 base atoms. The last atom at 51 has zero gross, so the exact buy leaves even the first two makers unchanged.

**Boundaries and self-cross.** A final ask at 63 is one tick above the cap. A bid at 47 is one tick below the floor. Neither can contribute a fill. A partial sale can take only the two better bids if they meet its net minimum. An exact sale against the same bids must leave all balances and orders unchanged. When an eligible order belongs to the taker, kill the entire proposal, including any earlier slices. The buyer and seller fixtures each encounter their own third order after the first two external makers would already meet the minimum. The self order and both external orders retain their quantities.

**Budget exhaustion before self-cross.** The Rust planner checks `remaining == 0` before testing the next maker's owner. The model tests the accumulated gross plus taker fees at the same point. With one eligible external ask of 2,501 at 50, the whole fill costs 1,250 gross plus one taker fee atom. The buyer's own ask of 2,000 at 50 is next in the queue. Both examples have a minimum of 2,501.

| Budget | Required result | Fault caught |
|---|---|---|
| 1,251 | `NeverSpent` reaches one settled fill. The own ask retains its full quantity and hold. | `pastBudget` wrongly inspects the own ask after the entire budget is spent, killing a completed buy. |
| 1,252 | `NeverOneLeft` reaches a killed ticket. The positive remainder reaches the own ask before sizing and leaves both orders intact. | `earlyDust` stops before the ownership check and wrongly commits the prefix. |

[The installed scenario](../direct-swaps.mjs) exercises whole-slice flooring, maker state, and self-cross handling. The two witnesses above check the ordering of these rules in the model. The model tracks exact fills and combined maker balances. Comparing individual owner records, detailed receipt fields and actual IC calls requires installed tests.

**Deadline and retry.** ICClock advances from review at time 1 to execution at 2 and a fresh ingress envelope at 3. The ingress lifetime extends past the business deadline. A new command with deadline 2 cannot enter at 2. A completed partial sale with deadline 3 can recover its original receipt at 3, even after reply loss. Changing its partial permission conflicts. A trapped attempt has no receipt. At 3 it can no longer execute under that deadline.

## Evidence and bounds

Run locally with CDK RSX 0.1.5, Java and the pinned TLA+ tools 1.7.4 JAR. The runner defaults to `multidex/target/tools/tla2tools.jar` and also accepts `TLC_JAR`.

```sh
out=$(mktemp -d)
python3 -B verification/direct/check.py "$out/direct" --check
```

[The runner](check.py) checks loaded ICIngress, ICClock, ICRules and Rechain sources, local inputs, configurations, complete state search, witness paths and the first failing step of each deliberate fault. The [summary](summary.json) records 139 distinct states, 33 witnesses and 31 detected faults. The checks include reversal of price or FIFO priority, rounding gross up, collecting fees on the aggregate, spending the original budget twice, a stale book, unchanged maker size, lost ingress payload, conflicting terms and a trap after dispatch. The trap must discard all effects of this message while retaining any earlier cancellation. Replay under a fresh ingress envelope preserves a committed outcome. A trapped request can be entered again against the current book while the original command remains live.

This finite design starts from 25 fixtures with one taker, three initial orders, one business key and at most one retry. Maker money is aggregated across counterparties while sizes and execution prices remain distinct. The independent expected table checks exact remainders, fees and balances. The reserve and maker control owners are unchanged, with the rolling cutoff disarmed. There are no ledger transfers in the trade. The model omits native overflow paths, owner authentication, maker expiration and cleanup, archival, wallet interactions and general correspondence to Rust or Wasm. Installed scenarios and separate native-scale tests are needed for implementation claims.

## Installed rollback supplement

The [rollback fixture](../direct-trap.mjs) fills all 128 working order slots with three resting orders and 125 killed directs. The next order triggers compaction. A fully funded sale of 2 ckSOL at 100.10 yields 199.9998 ckUSDC after the seller’s fee. The one-atom-higher minimum of 199.999801 must kill the sale.

[The local runner](rollback.py) adds four explicit traps to a temporary source copy. It verifies all source digests, requires the same wire schema, restores the exact sources and builds a clean image in the same directory for compiler-compatible KEEP. The released artifact is never instrumented. The [clean control](../direct-control.mjs) starts a separate fresh PocketIC instance using the retained release itself.

| Interrupted point | Observation checked before any retry |
|---|---|
| After applying the planned fill to temporary state | Both customers retain their original balances, holds, orders and empty execution histories |
| After writing the receipt and moving 125 tickets to the archive | The working set still contains all 128 orders, the archive is empty and the 125 prior receipts are unchanged |
| After a successful Rechain dispatch, before ingress return | No fill, fee, revision advance or new receipt survives |
| After dispatch of the one-atom minimum miss | No terminal kill or rollover survives |

Every trap is matched by its own diagnostic. After each, the test compares both private histories, all five reserve audits, wallets, total supplies and ledger block histories. A clean KEEP preserves the original state. One retry moves exactly 125 tickets to the archive, writes one new receipt and advances the revision once. An unchanged replay and a conflicting minimum leave the resulting state alone.

Recheck the [retained supplement](../../results/direct-rollback.json) against the release inputs and test sources, then reproduce from source in a fresh temporary directory with the environment in the [local instructions](../../exchange/README.md).

```bash
python3 -B verification/direct/rollback.py --check results/direct-rollback.json
python3 -B verification/direct/rollback.py
```

These four specific interruption points supplement the main release evidence. They cannot establish general model correspondence or characterize asynchronous ledger callbacks.
