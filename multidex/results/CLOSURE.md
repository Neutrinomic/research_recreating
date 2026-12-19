# Recovering an order after a missing reply

**Local exchange only. Public release remains on hold.** All funds and principals in this report belong to disposable PocketIC installations. The five test assets use local ICRC ledgers.

## What customers can do

An empty order lookup can mean the book refused the order, or the order can still arrive. A bid that failed on a full book could trade if repeated after a slot opens. The [desk](../exchange/client/README.md) keeps the original instructions and checks them without resubmitting the bid.

After checking status, choose **Review closing unused key**. Check the original account, market, amount, price, instructions and key. **Close unused key** permanently prevents that order from arriving later if its key is free. If the order has already arrived, the desk shows the ticket, existing fills and remaining hold. It may still trade. Use **My orders** to cancel its remainder under a separate review.

Do not close a key that was also a payment memo. A direct payment sent outside the prepared deposit flow may have no local record. Closing that key can prevent a later claim. The [API contract](../verification/closure/API.md) describes the receipt checks and remaining recovery limits.

## Installed outcomes

| Test | Result |
|---|---|
| [Restart at capacity](../verification/maker-restart.mjs) | After 128 replacements, a full book refusal was lost before reaching the gateway. A slot opened. Restarting Chromium and looking up the order twice left it pending, with exactly one order submission. |
| [Explicit recovery](../verification/admission-browser.mjs) | The browser lost a placement reply and a closure reply. After restart the original receipt allowed a withdrawal paying 99.999 ckUSDC once. In the other branch an independent bid won and kept its 10.01 ckUSDC hold. |
| [Placement versus closure](../verification/admission-order.mjs) | Six serial orders and a seventh with an independent placement yielded five closed keys and two accepted tickets. The test checked 196 combinations of caller, operation and terms, then a concurrent pair, eight more order variants and a partial fill leaving 5.005 held. Five ledger histories stayed unchanged. |
| [Delayed status](../verification/late-order.mjs) | A conflicting order origin could not clear the pending ordinary order. Later recovery required matching terms, origin and permanent ID. |
| [Changed image and repeat upgrade](../verification/keep-closure.mjs) | KEEP preserved an archived fill, partial bid, two extended stages and a payout lock. Alice closed key 135 while Bo's bid 135 remained live. A second KEEP, timer execution, cancellations and another compaction retained the closure. The original payout settled once. |
| [Injected failures](../verification/closure/seal_rollback.py) | Five traps during lookup, planning, application, listener processing and receipt read-back left both wallets, the payout lock, the full book, the lease and the Rechain tip unchanged. The next accepted bid took ID 257. These tests used separate instrumented images. |

The [other six schedules](../verification/admission-exit.mjs) tested a bid, a maker freeing a slot and a separately authorized withdrawal competing for 10.01 ckUSDC. Three bids met a full book. Two met insufficient free cash after withdrawal reservation. One bid won, so its owner had to cancel and authorize a fresh payout. Every schedule delivered 10.009 after the 0.001 fee. Replaying a paid request added no block. The six net payments totaled 60.054 ckUSDC.

The [original withdrawal rule](../verification/fundingreference/README.md) allows a debit of only the unreserved amount in play and refuses even that debit under the original production setting. The local custody implementation uses test-ledger payouts. The offline comparison also checked a lost acknowledgement with successive credits of seven, three and two. It retained 45 observations across eight groups and detected ten deliberately changed rules.

## What changed in RSX

[Root v10](../exchange/src/root/memory/v10.rs) attaches [venue v8](../exchange/src/venue/memory/v8.rs) while retaining the other memory owners. The [placement query](../exchange/src/spot/query/recovery.rs) and [Rechain reducer](../exchange/src/venue/seal.rs) decide a close in one IC turn. No order ID or book slot is needed. A fresh closure advances the venue revision once. An exact replay returns that original revision. The other owner, both swap legs, prepared transfers, old order clients, replacements and staged orders all retain their existing key rules.

The [ICP design check](../verification/admission/summary.json) exhausted 1,596 states, reached ten ordered witnesses and found counterexamples to all 18 deliberately changed rules. It uses ICIngress, ICRules and Rechain. It assumes correct owner authentication and one installation. It abstracts the complete book, price changes, compaction, payout dispatch and ledger history. The installed scenarios test these separately. No proof automatically links every Rust transition to that model.

## Cost and finite capacity

The [capacity exercise](../verification/admission-cost.mjs) starts with 128 live bids, 128 retired bids and a pending withdrawal lock. One customer closes 128 keys. The next closure is refused, another customer retains independent capacity and an ordinary withdrawal can still reserve all available funds. The test cancels this reservation without paying it. Replaying a successful closure works after the limit.

| Measured work | PocketIC result |
|---|---:|
| 128 new closures | 268,045,983 instructions |
| Page charges within those updates | 243,440,000 instructions |
| First, last and most expensive closure | 2,029,084 / 2,113,970 / 2,497,986 instructions |
| Heap pages on the first and last closures | 481 / 481 |
| Outbound calls and timer dispatches for closures | 0 / 0 |
| Full profile including reads, unrelated actions and their timers | 306,262,766 instructions |

Four complete Reactor timer groups belonged to ordinary trading, cancellation and payout reservation. No closure sent a ledger message. The memory sample covers one customer's limit. It does not measure all 2,048 possible closures across 16 seats. The journal holds 65,536 entries with 1,024 protected for recovery and exits. A missing decision at quota or after ordinary journal exhaustion can still block new desk instructions.

The [isolated workload](closure-workload.json) used 12 accounts and at most six outstanding orders. All 1,152 orders completed in 3.425 seconds of local harness time, with 576 fills, no refusals, no timeouts and no outstanding work. Each customer retained 96 receipts. All five ledgers reconciled. The 95th percentile was 17.83 ms and the mean cost was 12.92 million simulated cycles per update. A separate saturation run rejected 72 further placements with code 7. These timings include the PocketIC driver and do not establish subnet throughput.

## Evidence and limits

The [release record](closure-release.json) binds [305 application inputs](closure-sources.tar.gz), 338 verification inputs, [78 reviewed reports](closure-cases.json), 101 installed reports including 22 KEEP rehearsals, and 15 workload runs. All [122 archived receipt and report digests](closure-evidence.tar.gz) matched. The installed Wasm is 3,014,159 bytes with SHA-256 `c9a9537f1dbde954f54758941517c765fe64d6d20deeb6cce1bc781e49fa204a`. The [manifest](../exchange/artifacts/closure/exchange.manifest.json) digest is `3a2ee6a6726461429682c11aaf0dd2a77ee0f0b93022a050dc1056b2136469db`. All 73 prior Wire methods are retained. The two new methods bring the total to 75.

The combined run passed 201 native tests, 146 JavaScript tests, 37 coverage gate tests and 14 separate native witness replays. Seven exchange design checks exercised 83 witnesses and 66 deliberate faults. The gate reviewed 32 supplementary model groups and seven rollback suites with 41 named sites, plus a separate route probe. The bounded settlement check covered 31,552 states and remains conditional on 11 assumptions. Implementation correspondence remains unresolved. The sampled local order, cancel, replay and sweep paths made no outbound calls. A sampled payment used one ledger call and one timer dispatch.

The [journey register](../PARITY.md) still records 22 of 106 verified locally, 67 partial and 17 open. D-06 remains partial. A missing marker, a conflicting legacy payment, permanent capacity exhaustion, staged aliases and trading identities for pools still need work. Public authentication, governed peers and price inputs, recovery of unassigned receipts, storage growth, financed positions, LP and insurance accounting, seasons, archives and the assistant remain outside these results.

The [original pool replays](../verification/poolreference/README.md), [pool funding model](../verification/poolfunding/README.md) and [arithmetic](../verification/poolbounds/README.md) are separate design work. They specify how a failed open should leave 200 in the original wallet, 50 in its pool and zero debt after a 50 top-up from 250. This image has no pool funding or lending API.

## Reproduce locally

Use the [local tool cache](../exchange/README.md) and [pinned original checkout](../reference/README.md). Set `CHROMIUM_PATH` to an installed Chromium browser if it is absent from PATH. Run the following in the repository root. Set `core_run`, `rehearsal` and `additional` to the fresh directories printed by their respective runners. Rehearsals use local simulators.

```bash
export POCKET_IC_BIN="$(command -v pocket-ic)"
export TLC_JAR="$PWD/multidex/target/tools/tla2tools.jar"
export CARGO_NET_OFFLINE=true
manifest=artifacts/closure/exchange.manifest.json
python3 -B verification/release.py --check-stall-baseline
bash multidex/verification/check.sh --check
bash exchange/check.sh "$manifest"
LOCAL_PATH_JOBS=6 bash verification/paths.sh "$manifest"
python3 -B verification/record.py "$rehearsal" "$additional" "$additional/cases.json"
bash verification/check.sh "$core_run" "$rehearsal/design" "$rehearsal" --measure "$additional"
python3 -B verification/receipts.py results/closure-release.json results/closure-evidence.tar.gz
python3 -B coverage/check.py --require-verified
```

The last command deliberately returns a failing exit status while coverage is incomplete. The combined check verifies the [retained failure controls](../verification/closure/). To rebuild the instrumented controls without replacing reviewed results, run the seven rollback scripts without `--check` in a disposable copy of the workspace. Each writes to a fixed result path. For the separate pool design run `bash verification/poolfunding/rehearse.sh`.
