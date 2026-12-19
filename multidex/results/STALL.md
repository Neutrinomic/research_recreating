# When the next price round does not arrive

**Local testing only. Public release remains on hold.** The exchange now lets a customer choose what happens if a price round stalls. A separate [recovery test](../verification/maker-restart.mjs) also found an unresolved problem. If the desk loses a full-book refusal, it can block the customer from starting a withdrawal even when every atom is free.

## Try a partial fill

With the [local prerequisites](../exchange/client/README.md#start) in place, run this from the workspace root. The desk starts on loopback. It uses disposable test identities and a single price snapshot.

```bash
POCKET_IC_BIN="$(command -v pocket-ic)" node exchange/test/desk.mjs --prices
```

1. On a fresh desk deposit 200 ckUSDC as Alice and 0.002 ckBTC as Bo. Bo offers 0.001 ckBTC at 60,500 using an ordinary limit order.
2. As Alice, review a staged **limit** bid for 0.002 ckBTC at 72,000. Select the separate 30-second option. Confirm promptly. The full reservation is 144.144 ckUSDC.
3. Refresh staged orders after about 16 seconds, before the deadline. The prior mark of 60,000 caps the bid at 61,200. The trade at Bo's price costs 60.50 plus 0.0605 in fees. Alice now holds 0.001 ckBTC. Of the original 200 ckUSDC, 61.2612 is still reserved for the bid and 78.1783 is free.
4. Review the released order by ID and cancel its remainder. Alice has 139.4395 ckUSDC free. The first fill stands.

The [loopback test](../verification/stall/desk.mjs) checks those amounts, rejects Bo's ID and repeats the correct cancellation without returning the money twice. Start over if the mark is older than 180 seconds. This launcher has no second publication. The [periodic launcher](../operations/staged-desk.mjs) exercises the fresh-price path.

## What the customer authorizes

Ordinary staged orders keep their existing deadline of at most 15 seconds. The [extended methods](../verification/stall/API.md) require more than 15 and at most 60 seconds remaining at admission. Both deadline and policy belong to the original request key. A restart, retry or upgrade cannot opt the owner in.

| At the first eligible service turn | Result |
|---|---|
| Hard deadline or disconnect cutoff reached | No trade. Release the hold once. |
| A valid later price round has already been applied | Use the original terms, even when a timer is due. |
| At least 15 seconds have elapsed, with no qualifying later round | An extended fill-or-kill order refunds in full without taking any depth. |
| Extended limit with a usable prior reference | Cap the bid at 102% of the reference rounded down, or raise the minimum ask to 98% rounded up. Preserve any stricter customer limit. |
| Missing, stale or unusable reference, or unusable notional | Refund in full. |

The original instruction and effective resting price stay visible. A [browser test](../verification/stall-browser.mjs) lost the placement and cancellation responses and rejected an inconsistent price. Its 24.024 ckUSDC reservation reconciled to 10.16015 spent, 10.2102 still held and 3.65365 released. A [separate bound](../verification/sellbounds/README.md) checks sellers' proceeds before authorizing cancellation. It accounts for per-fill rounding and the different maker and taker fees. The initial pass can have 127 counterparties. Later fills can continue across book compactions. Seven integer proofs, seven witnesses and seven altered rules covered the arithmetic. The checker accepted 2,888 nonempty prefixes and rejected 48 invalid examples.

## Recovery under pressure

The [funding test](../verification/credit-slice.mjs) let the reply for a 7 ckUSDC pull go unread, credited another 3 and left a 2-unit grant unused. A bid held 4.004. An attempt to withdraw one atom too much failed. The first payment sent 5.995 and paid a 0.001 fee. After the last pull and a cancellation, the second sent 6.003 plus the same fee. Both used one protected slot while the 48 ordinary slots were occupied. Three approvals, three pulls and two withdrawals cost 0.008 in ledger fees. All five payment records were archived. The ending exchange reserve and customer liabilities were zero. The [original Bridge contract](../MULTIDEX.md#35-acceptance-checks) uses a separate cumulative sequence.

The [restart test](../verification/maker-restart.mjs) replaced every order on a full 128-order book. The exchange refused the next bid. The harness dropped the reply before the gateway could cache it, closed Chromium, freed a slot and restarted the browser with the original local storage. Two status checks caused zero resubmissions. The warning stayed private to Alice. All holds eventually reached zero and all five ledger histories matched. The desk still blocks new instructions including withdrawals for Alice. An empty lookup alone cannot distinguish a refusal from an order that is still in flight. A recovery action must resolve that race before clearing the pending request.

The [supplemental exit test](../verification/admission-exit.mjs) confirmed that a separately authorized withdrawal remains possible through the canister. Each of six schedules started with 128 live orders and Alice's 10.01 ckUSDC. Three turns competed for that balance or for space in the book. Each ran once. The harness knew the order result, and the customer used two ticket reads without sending another order.

| Order of committed turns | Bid | First withdrawal reservation |
|---|---|---|
| Bid, payout, free slot | Full book | Accepted |
| Bid, free slot, payout | Full book | Accepted |
| Payout, bid, free slot | Full book | Accepted |
| Payout, free slot, bid | No free funds | Accepted |
| Free slot, bid, payout | Resting at 10 | Refused |
| Free slot, payout, bid | No free funds | Accepted |

When the bid won, the owner cancelled it and authorized a new payout with a fresh key. Six withdrawals paid 60.054 in total after fees. The maker retained 1,271.27 in holds. No order and payout used the same money. The [supplemental receipt](stall-admission-exit.json) covers a separate run on the identical image, outside the 96-report suite. This does not resolve an uncertain browser marker or establish the outcome for an unobserved schedule.

Two runs of the [proposed ICP recovery model](../verification/admission/README.md) agreed on 1,596 states, ten ordered witnesses and 18 fault controls. The owner could explicitly close an unused key. Either the original order landed first and stayed intact, or the closure prevented its later execution. An empty lookup granted no permission to trade. No such closure method exists on this build.

## Model and implementation checks

The [initial ICP model](../verification/timeoutpolicy/README.md) explored 202 states in 48 schedules with 28 witnesses and 28 deliberate faults. The [service model](../verification/stallpolicy/README.md) distinguished publishing a price from processing a waiting order. It visited 150 states across 36 schedules with 12 witnesses and 16 fault controls. The [installed races](../verification/stall-race.mjs) tried all six orders of publication, service and cancellation one nanosecond before the stall, at equality and one nanosecond later. Four scenarios used fresh prices, five used prior prices and nine ended in cancellation. Additional cases checked hard expiry, reference age, pause, disconnect and epoch changes.

The [Rechain reducer](../exchange/src/venue/staging.rs) projects the whole disposition. [Reactor scheduling](../exchange/src/venue/timer.rs) separates a soft wake from the owner's hard cutoff. Ledger posting remains a [Takt workflow](../exchange/src/workflows/settlement/operations.rs). The existing root v9 and venue v7 layouts retain extended decisions in the stage status. The [upgrade test](../verification/keep-stall.mjs) kept the older bid, two short holds and a payout lock across a changed image. Neither old order acquired a longer deadline. A second KEEP preserved the tightened bid and two waiting sales. The timer killed one FOK and sold 0.5 into the bid. Closing the rest released exactly 5.1051.

[Ten deliberate traps](stall-timeout-traps.json) in an instrumented image covered two timers and eight ingress points. The held funds, queue, resting ask and journal tip survived. The clean candidate then committed a single refund and a single limit decision. A separate clean run reproduced the result. These probes test selected interruption points.

## Where the original differs

[The upstream replay](../reference/README.md) passed 25 Motoko files and 2,052 frontend checks at commit `087d668bfece`. The [clamp comparison](../verification/timeoutpolicy/motoko.json) found one-tick differences in 4 of 1,001 buys and 986 of 1,001 sells. The local rule uses integer arithmetic and a positive reference with an assumed one-to-one ckUSDC peg.

The [maker model](../verification/makerprotection/README.md) checked 55 schedules, 177 states, 25 witnesses and 37 fault controls. The [original Motoko replay](../verification/shieldreference/README.md) showed that using six-decimal cash for the eligibility calculation can reverse a maker's protection in either direction. A future implementation needs eight-decimal exposure tests and native-unit settlement. This build admits funded customer orders. It has no pool identities, privileged maker levels or automated market maker. T-03 stays partial.

The [offline F-03 and F-04 replay](../verification/fundingreference/README.md) checked 45 original Motoko observations in eight scenarios with ten deliberate faults. The Bridge resent 10 with a pending hint of 2 after losing the acknowledgement for 7. Only 3 was credited and 2 stayed reserved. A legacy call omitting the hint consumed those reservations. The original play account could debit the 6 free units of a 10-unit wallet with 4 held. The original production branch refused both attempts because it had no payout leg. The ICRC exchange tests actual transfers between local canisters instead.

## Calls, cost and capacity

The [full-book runs](../verification/stall-sweep.mjs) cleared 127 eligible makers and then 124 after compaction. One expired quote, a self-cross and an ask one tick above the cap did not trade. The 251 fills totaled 25.102 ckUSDC in gross value, 0.025102 in taker fees and 0.012551 in maker fees. Closing the remainder returned 0.306306. The two measured turns used 3,688,219 and 4,404,808 instructions with zero outbound calls.

The [capacity rehearsal](../verification/stall-capacity.mjs) admitted 128 waiting orders in two groups. Their combined hold fell from 129.409280 to 121.542272 ckUSDC. A cancellation made room for order 129. Compaction preserved order ID 65 and the timer returned 127 expired holds. The [cost check](../verification/stall/cost.py) counted 380,026,541 instructions across 151 windows and 11 internal timer dispatches. One manual decision cost 3,074,456 instructions. Peak dirty pages in an execution were 15 heap and zero stable, with 65,536 bytes per page.

The [local workload](stall-workload.json) used 12 customers with up to six outstanding orders in the sustained run. All 1,152 updates finished in 3.640 seconds with 576 fills, no refusals, no timeouts and no undrained work. The median was 15.6 ms and the 95th percentile was 20.9 ms. About 317 updates per second measures the PocketIC submit, tick and poll loop on this host. It cannot predict public subnet throughput. The workload ran after the other project tests had finished. Ordinary matching, sweeps and cancellation sent zero calls. A sampled payment used one ledger call plus one timer dispatch.

## What passed and what is missing

The [release record](stall-release.json) binds [296 application inputs](stall-sources.tar.gz), 300 verification inputs, [73 reviewed reports](stall-cases.json), 96 installed reports including 21 KEEP rehearsals, and 15 workload reports. The [evidence archive](stall-evidence.tar.gz) passed all 117 digest checks. The two additional capacity scenarios ran against the same manifest and simulator before measurement. The reviewed build passed 190 Rust tests, 131 client tests and 29 checks for inconsistent evidence. Its 2,940,125-byte Wasm grew by 9,908 bytes over the [previous build](HANDLES.md). All 71 previous Wire methods retained their signatures. The two new methods are opt-in updates.

The seven exchange ICP model groups reached 83 witnesses and detected 66 deliberate faults. The gate checked 31 supplemental groups and replayed 14 witnesses in Rust. The settlement model visited 31,552 states. Its result is conditional on 11 assumptions. These checks cover named scenarios and models. They leave correspondence with the entire deployed implementation unresolved.

The [journey register](../PARITY.md) records 22 of 106 cases verified locally, 67 partial and 17 open. Real authentication, governed peer and price bindings, unmatched-deposit recovery, storage growth, reliable access to exits and sustained operation remain open. The ledger-backed product also lacks pool and margin execution, insurance, Earn, seasons, the full archive and the assistant. The [original funding replay](../verification/fundingreference/README.md) and [proposed recovery design](../verification/admission/README.md) are separate follow-up work. Neither changes this build's release status.

## Reproduce locally

Use the [pinned cache](../exchange/README.md) and [original checkout](../reference/README.md). Run from the repository root with Chromium available. Set `core_run`, `rehearsal` and `additional` to the new directories printed by the corresponding runners. The final strict check should exit 1 while parity is incomplete.

```bash
export POCKET_IC_BIN="$(command -v pocket-ic)"
export TLC_JAR="$PWD/multidex/target/tools/tla2tools.jar"
export CARGO_NET_OFFLINE=true
manifest=artifacts/stall/exchange.manifest.json
python3 -B reference/run.py --offline
python3 -B reference/oracle.py
python3 -B verification/release.py --check-handles-baseline
bash multidex/verification/check.sh --check
bash exchange/check.sh "$manifest"
LOCAL_PATH_JOBS=6 bash verification/paths.sh "$manifest"
python3 -B verification/record.py "$rehearsal" "$additional" "$additional/cases.json"
python3 -B verification/sweepbounds/check.py --check
python3 -B verification/sellbounds/check.py --check
bash verification/check.sh "$core_run" "$rehearsal/design" "$rehearsal" --measure "$additional"
python3 -B verification/receipts.py results/stall-release.json results/stall-evidence.tar.gz
bash verification/admission/exit.sh
python3 -B verification/fundingreference/replay.py --check
python3 -B verification/admission/check.py "$(mktemp -d)/admission" --jobs 4 --check
python3 -B coverage/check.py --require-verified
```

The combined check validates retained fault controls. To reproduce the instrumented builds, use a separate disposable workspace and run the [rollback runners](../verification/stall/) without `--check`. The two loopback desk checks can also run individually with `node verification/stages/desk.mjs` and `node verification/stall/desk.mjs`. No step requires a public installation or a funded identity.
