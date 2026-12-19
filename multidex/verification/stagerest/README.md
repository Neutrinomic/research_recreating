# T-01 funded staged limits

[StageRest](StageRest.tla) checks the worked [C4 trade](../../MULTIDEX.md#c4-trade-and-cancel) against [T-01](../../MULTIDEX.md#46-rsx-acceptance-checks-and-proposed-refinements). It extends the [funded FOK design](../staging/CONTRACT.md) to a limit buy. A crossing slice can settle while the rest stays on the book. The model covers design behavior. The [v9 methods](API.md), [installed trade](../limit-trade.mjs), [browser](../limit-view.mjs) and [changed-image KEEP](../keep-limits.mjs) have separate checks.

## Money and priority

Alice starts with 250 ckUSDC and bids for two ckBTC at 101. Each modeled lot is one ckBTC. The quote amounts below use six-decimal ckUSDC. Prices are test fixtures.

| Committed outcome | Alice's free quote | Held quote | Alice's ckBTC | Cumulative buyer fee | Each protocol account |
|---|---:|---:|---:|---:|---:|
| Parked under private key 41 | 47.798 | 202.202 | 0 | 0 | 0 |
| One fill at Bob's ask of 100 | 48.799 | 101.101 | 1 | 0.100 | 0.075 |
| Cancel or expire that remainder | 149.900 | 0 | 1 | 0.100 | 0.075 |
| Alternatively a seller takes the remainder at 101 | 48.8495 | 0 | 2 | 0.1505 | 0.15075 |

The hold covers the full cap plus a rounded-up ten-basis-point fee. Bob receives 99.95. Alice pays 100.10 and can spend the 1.001 saved on the first lot immediately. The next ask of 102 is outside her limit. If a later seller reaches Alice's resting bid before expiry, Alice is now the maker. She pays 101.0505 and the seller receives 100.899. Cancellation, disconnect expiry and hard expiry preserve every earlier fill and release only the remaining hold.

The model compares fills, timestamps, stock, exact balances, fee allocation, public IDs, reserved capacity and conservation against literal expectations after every step. Other books exercise no crossing, two fills, better price, earlier time and lower ID. A separate price report of 93 still executes the worked trade at Bob's 100.

## Timing and recovery

- Park at second 11 with an absolute deadline of 26. A dispatch from 10 arriving at 12 and a dispatch exactly at 11 both fail. The accepted primary report dispatched at 12 and applied at 13 permits release. A wrong market, wrong epoch or diagnostic cannot authorize it.
- Before release, the owner cannot cancel before second 14 or during a later same-market fetch. A separate fetch can start just after 13. After release the owner can cancel by the original key or assigned public ID 3 even during that fetch. The original deadline remains in force. At or after 26, expiry wins over release and a later trade even with a delayed sweep.
- The clock represents the first, second and final nanoseconds of a second by three ordered ranks. Twenty-four schedules permute cancel versus release around the three- and fifteen-second cutoffs, with or without a fetch. Six more permute cancel versus a later sale around expiry. Another 21 fixed schedules cover the worked trade, priority, funding, identity, capacity, pause, disconnect, epoch reset and recovery.
- The SDK's IC ingress, clock, commit and KEEP upgrade rules exercise lost replies, retries, conflicts, busy admission and traps. Rechain commits the venue and journal projections together. The checker replays the history after each step and rebuilds both projections after KEEP. A retry or refusal consumes no new record. The modeled actions issue no ledger calls.

## Two protected journal entries per waiting limit

One entry releases a waiting limit onto the book. A second can cancel or expire its live remainder. Each waiting limit also consumes one of the shared 128 order slots. On release the obligation falls from two entries to one if any quantity rests. A terminal result releases all unused capacity. Other admission paths must respect these reservations.

The [journal budget](../journal/README.md) includes at most `5 + 128 + 8 × (1 + 64) + 16 = 669` entries for non-order work. For every count `w` from 0 through 128, the full-book bound is

```text
669 + (128 − w) + 2w = 797 + w ≤ 925 ≤ 1,024
```

The tight checkpoint conservatively retains two public maker slots and 125 other waiting limits. Together with non-order work those require 921 entries. At 923 remaining entries, an extra history page fails. Release leaves 922, and closing the remainder leaves 921. From 924 a single surplus page fits before release and expiry. Separate one-entry-short probes apply the 68, 66 and 2 additional entries for preparation, dispatch and retry. These probes isolate the journal arithmetic from other admission limits. New staging is blocked at 1,024.

The [mixed-queue solver](budget.py) obtains the configured limits from Rust. For every integer mix of live orders, FOKs and waiting limits within the shared book bound, any subset of released limits may leave public remainders. There is still room to close all promised work. Separate obligations cover preparation, initial dispatch, retry and surplus pages. Each includes a boundary witness and a deliberate omission of the waiting-limit reserve. The [Rust admission test](../../exchange/src/history.rs) exercises all 129 waiting counts.

## Reproduce locally

Use Java, CDK RSX 0.1.5 and the pinned TLA+ tools 1.7.4 JAR. From the workspace root run

```sh
python3 -B verification/stagerest/budget.py
out=$(mktemp -d)
TLC_JAR="$PWD/multidex/target/tools/tla2tools.jar" \
  python3 -B verification/stagerest/check.py "$out/stagerest" --check --jobs 3
```

[The runner](check.py) invokes `cdk-rsx model check --target ic` in fresh output directories. It verifies input and SDK hashes, a drained safety queue, nonempty witness traces and a post-initial violation of `StageRestSafety` for every fault. The [reviewed summary](summary.json) covers 243 states, 51 schedules, 30 witnesses and 42 detected faults. The temporary directory holds the raw logs.

The bound is one staged buyer, two one-lot asks and one possible later sale. Accepted reports, the active fetch and policy flags are trusted local inputs. See [price policy](../prices/README.md) and [hold arithmetic](../staging/README.md) for separate checks. This suite omits multi-buyer scheduling, self trades, sell-side staging, fallback validation, arbitrary rounding and overflow, cross-API replay indexes, actual ledger operations, full queue histories, serialized upgrade bytes and eventual cleanup. The expiry rule bounds execution time. It cannot guarantee when a delayed refund becomes visible.
