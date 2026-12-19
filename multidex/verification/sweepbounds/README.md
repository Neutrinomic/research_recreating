# T-03 · Bounded matching and remaining collateral

**Partial evidence for the local funded spot book.** A new single order can meet at most 127 makers. A staged limit that fills partly keeps its remaining reservation through packing. An expiry returns only that remaining hold. The checks cover [the local matching rules](../../exchange/src/spot.rs) and selected arithmetic behind the [release worker](../../exchange/src/venue/release.rs). The original AMM sweep and stalled-price policy remain outside this result.

## Run offline

From the repository root with Python 3, Z3, Git, Rust 2024 and the [pinned local checkout](../../reference/README.md) available, run

```sh
python3 -B verification/sweepbounds/check.py --check
```

The default reference path is `/tmp/public-multidex`. Pass `--upstream PATH` for another local clone at the same commit. The runner reads committed blobs with Git, compiles a temporary native fixture and compares all results with [summary.json](summary.json). It does not install a canister or run the upstream shell tests. Use `--write` only when intentionally refreshing the reviewed record.

The [runner](check.py) checks 15 integer claims. For each, the negated claim must be unsatisfiable, a boundary example must satisfy the claim, and a deliberately faulty rule must admit a counterexample. These are arithmetic checks using Z3. The [staged order](../stagerest/README.md), [order ID](../orderhandles/README.md) and [packing](../rollover/README.md) models separately check finite ICP and Rechain schedules.

## Why the working log fits

At committed boundaries let `n` count occupied slots including terminal tickets, `r` resting orders, `f` working fills and `p` pending instructions. The induction assumptions are

```text
0 ≤ r + f ≤ n ≤ 128
0 ≤ r + p ≤ 128
```

All counts are nonnegative. The empty book satisfies both inequalities. [Staging](../../exchange/src/venue/staging.rs) admits a new pending instruction only when the second bound has room. [The ordinary reducer](../../exchange/src/venue/reducer.rs) checks occupancy again after planning a limit or post-only order. Cancellation and expiry can remove live obligations.

| Step | Bound and reason |
|---|---|
| Prepare a release | At least one instruction is pending, hence at most 127 resting orders. If all 128 physical slots are occupied, [packing](../../exchange/src/spot/query/rollover.rs) retains only resting tickets, archives the old executions and resets the working fill count. Otherwise there is already a free slot. |
| Find and order candidates | Before a new single ticket, at most 127 physical rows are filtered. Sorting uses price then working slot. For two surviving rows, the earlier row's new position is its number of preceding survivors. The later row has at least one more. Stable packing preserves equal-price priority. |
| Walk the sorted list | Every self-skip, positive slice and final zero-cost stop consumes a distinct candidate. Up to 127 visits are possible. With `k` new fills, `k ≤ r`, hence `f + k ≤ n ≤ 127` before appending the new ticket. Sorting, earlier sweeps and journal work have separate costs. |
| Apply a spot fill | Taking the smaller remaining quantity closes at least one of the two live tickets. Adding one fill preserves `r + f ≤ n` with the taker included. Dust cleanup can only reduce the live count. A failed FOK commits no tentative fills or self-cancellations. |
| Include existing route history | For a [direct](../../exchange/src/spot/route/direct.rs) or [paired](../../exchange/src/spot/route/partial.rs) route assume distinct makers, disjoint markets for two legs, and at most one surviving partial maker per leg. Charge that slice to its terminal taker. A partial sale may close with unspent input. The route inequality uses terminal status, without requiring full consumption of the requested amount. |
| Drain a fixed cohort | Count all new fills since the start of the cohort, even those later archived. With no arrivals or other placements, cumulative new fills plus resting and pending obligations stay at most 128. A spot release can leave either a partially filled last maker or a resting taker. Each successful release removes one pending item. Before a release at least one item remains, so the resulting cumulative fill count is at most 127. |

The 127-fill conclusion applies to new placement work from the stated invariants. The more permissive shape check alone can admit 128 prior fills and no live rows at a restored checkpoint. Packing retires those fills before another placement. The proof assumes working slots and retained receipt indexes are consistent. The [upgrade and replay scenario](../keep-handles.mjs) exercises those indexes on PocketIC.

## Funds and time

The [price and fee lemmas](../staging/holds.py) use all three distinct base scales. A bid holds the ceiling of its quote plus the rounded-up taker fee. A fill debits the price at the resting maker and its fee, floored per slice. The former hold covers this debit and the newly rounded remainder. A sale debits exactly the sold base units. The [balance adjustment](../../exchange/src/spot.rs#L164) returns any difference to free funds. Other holds and locked withdrawals remain separate. A later cancellation releases the current hold once. The integer argument assumes representable values and a valid initial reservation.

For a buy of two ckBTC at 101, the original hold is 202.202 ckUSDC. One unit bought at 100 spends 100.100 and keeps 101.101 reserved. The buyer's initial 47.798 free rises to 48.799. Cancelling leaves 149.900 free. Using the original reserve for that refund is a deliberate fault.

After overdue work is swept, assume two same-market entries have valid deadlines, the same epoch and a valid published report. If the dispatch strictly postdates the newer entry it also postdates the older one. Equality with creation or reaching the deadline forbids executing the affected entry. The [worker](../../exchange/src/venue/release.rs) scans at most 128 pending rows per pass and chooses one eligible release or a reset. Its expiry sweep can close multiple rows. A qualifying immediate trade can receive a busy response while an eligible same-market stage is ahead.

A frozen queue of 128 needs at most 128 **successful turns that remove work**. This excludes empty polls, unavailable prices, late scheduling, failed journal admission and traps. The [timer](../../exchange/src/venue/timer.rs) parks on a refused service turn until a change or rebind. A delayed cleanup can leave an expired hold visible. The rank argument gives no time guarantee, instruction limit or proof of scheduler fairness.

## Native checks and reference gaps

[The native probe](native.py) extracts the matcher and packing definitions, omits the storage derives, includes the actual unit arithmetic and supplies [two wallets](probe.rs). With overflow checks enabled, 128 full-book cases cover zero through 127 executions, totalling 8,128 fills. The cases check equal-time FIFO, cheaper asks, skips for expiry and self-cross, maker and taker balances, fees, packing and repeated expiry. Separate probes cover 127 consecutive self-makers, 126 self-makers followed by an eligible ask, a packed partial maker, two dust directions and a killed FOK. This fixture bypasses API authorization, storage indexes, the journal, ledger calls and IC scheduling.

The runner pins five original shell fixtures and reads the reference constants from `src/backend/main.mo` and `src/backend/lib/MatchingEngine.mo` at commit `087d668bfece20ccdc0646e284c55848b8d407ec`. They document remaining [T-03](../../MULTIDEX.md#46-rsx-acceptance-checks-and-proposed-refinements) differences.

* `test_walk_scan_budget.sh` exercises broader depth. The original uses 256 matching iterations, 512 preview visits and 512 sweep visits per side. Fresh and timeout passes check thresholds of 256 releases or 1,024 fills before starting another release. Local capacity and the one-release service rule do not reproduce the larger backlog or its continuation behavior.
* `test_sweep_expired_order.sh` depends on AMM repricing and resubmitting an aggressor with its latest quantity. Local expiry and packing cannot establish this behavior. The original 15-second price timeout, user-only fallback, maker exclusions and adverse-price collar are separate from a customer deadline.
* `test_self_trade_prevention.sh` compares beneficial ownership including margin pools. Local tests compare wallet seats.
* `test_unfunded_maker_notice.sh` removes or shrinks unfunded makers and reports the outcome. The local matcher reserves the debit in advance. The argument assumes other business operations respect that reservation.
* `test_zombie_free.sh` checks the absence of zero-size resting orders. The native examples and remaining-quantity partition cover the funded path only.

These checks establish neither complete original journey parity nor universal correspondence between the arithmetic and the installed Wasm.
