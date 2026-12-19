# Funded staged orders on local ICP

**Public release remains on hold.** The [v8 manifest](../exchange/artifacts/stages/exchange.manifest.json) identifies Wasm `931b71bd0dfbfc30bf40fa69ac43aab6764558aa1659c46884665562b126f2a8`. All tests used disposable PocketIC installations. The five test principals labelled ckUSDC, ckBTC, ckETH, ICP and ckSOL identify independent copies of the pinned ICRC ledger. No live market data or public funds were used.

## Try it locally

After the [local setup](../exchange/client/README.md#start), run the [optional publisher fixture](../operations/staged-desk.mjs) from the workspace root.

```bash
POCKET_IC_BIN="$(command -v pocket-ic)" node operations/staged-desk.mjs
```

Open the loopback address printed by the launcher. Each person is a selectable test identity. Use a trusted local machine. Stopping the process discards all state.

1. As Bo, deposit two test ckBTC. Place a regular sell limit for one at 95 ckUSDC.
2. As Alice, deposit 100 test ckUSDC. Select ckBTC, open **Wait for the next price round**, refresh and review a buy for 0.2 with a limit of 100. Choose a 15-second deadline. Confirm promptly.
3. Alice reserves 20.02 ckUSDC. After four seconds, refresh staged orders. The price report only controls when the order can match. The existing ask at 95 sets the execution price. Alice spends 19 plus 0.019 in fees, leaving 80.981 free and 0.2 ckBTC. Bo receives 18.9905 ckUSDC and has 0.8 ckBTC still on sale.
4. Check the original request key after another round. The [loopback test](../verification/stages/desk.mjs) checks both histories, the order link, a second publication and the remaining public depth.

The test host supplies a new fixed price round on the next desk interaction once four seconds have elapsed. Idle time does not create backdated prices. If that first interaction is after the deadline, the order expires. The standard `--prices` launcher still supplies one initial round. Neither launcher exposes a publisher method over HTTP.

## Reviewed journeys

| Case | What the local runs established |
|---|---|
| J-08 | [Immediate](../verification/enter-overlap.mjs) and [staged](../verification/stage-overlap.mjs) browser orders preserved the draft and selection across depth changes. Repeated Enter sent one confirmed instruction. A second key arrived before release. Both staged orders filled once. |
| J-13 | [Six five-second orders](../verification/stage-races.mjs) used primary and fallback prices. A later collection blocked cancellation at second three. The turn at four filled. Turns at five and nine refunded. The [departure test](../verification/departure-view.mjs) retained earlier partial fills across sign-out. |
| T-06 | [Owner cancellation](../verification/stage-exits.mjs) checked one nanosecond before and exactly at age three. A later outstanding dispatch blocked both cancellation methods just before the 15-second deadline. At equality both allowed the safety refund. Both serial orders of release and cancellation produced one result. |
| P-03 | [Clock checks](../verification/stage-clock.mjs) placed the triggering dispatch one nanosecond before, exactly at and one nanosecond after acceptance. Only the last qualified. A fallback aged 180 seconds could release an order. One nanosecond more could not. An older anchor alone never authorized a trade. |

[Mobile and desktop](../verification/stage-view.mjs) checks covered stale consent, switching accounts, two lost replies and private receipt recovery. [Competition for depth](../verification/stage-priority.mjs) assigned the available two units to the earlier committed instruction even at the same timestamp. The next order was killed without a partial debit. During an eligible release the venue rejects new same-market liquidity, including post-only entries, and both routes through the market. [Quote checks](../verification/stage-races.mjs) verified that direct and paired previews block at the same point and include due refunds without changing the wallet. Other markets remain usable.

## Funds, replay and restart

The [v8 root](../exchange/src/root/memory/v8.rs) binds [venue v6](../exchange/src/venue/memory/v6.rs). The [worker](../exchange/src/venue/release.rs) selects accepted evidence. Only the [recorded projection](../exchange/src/venue/staging.rs) can convert a hold into a terminal order. Existing immediate methods retain their original signatures. The five additions are documented in the [Wire contract](../verification/staging/API.md).

[Two upgrades](../verification/keep-stages.mjs) first preserved the v7 price state, pending comparison, swaps and payout lock. A second KEEP retained three live stages. One expired. A fresh dispatch filled the earlier bid and killed the later one. Replaying after compaction changed neither outcome. [Native replay](../exchange/src/venue/tests/stages.rs) compares every prefix of a mixed journal against the recorded evidence independently of the current pricing epoch.

[Five temporary traps](stages-decision-traps.json) interrupted release of the original hold, book writes, receipt updates, the Rechain listener and the return before the IC reply. Each left the hold, maker depth, both accounts, receipt and journal tip unchanged. A retry after KEEP committed exactly two fills, 30,150 fee atoms and one decision. The clean image reproduced the same totals. Separate probes repeated [three price traps](stages-price-traps.json), [six paired-swap traps](stages-rollback.json) and the [exact route controls](../verification/route-trap.mjs). Instrumentation was confined to disposable builds.

## Resource use

The [installed profile](../verification/stage-cost.mjs) accounted for 55,607,986 instructions across 15 windows, with seven scheduler self-dispatches and no ledger sends. The peak dirty memory was 11 heap pages and zero stable pages. Each row includes any observed timer work in that window.

| Local action | Instructions |
|---|---:|
| Park the first order | 4,607,210 |
| Read its receipt | 335,508 |
| Cancel after commitment | 2,241,107 |
| Expiry and release of the hold | 3,652,666 |
| Manually process one eligible order | 2,537,520 |
| Park eight orders | 21,420,528 |
| Publish and automatically resolve all eight | 7,036,378 |

[Full-capacity testing](../verification/stage-drain.mjs) filled 127 bids against one maker, compacted the book and killed 128 more with no depth. Each queue finished on the next observed PocketIC tick after publication. All 255 replays left the balances and five ledger histories unchanged. These observations establish local progress for those schedules. They provide no public latency guarantee.

The [sustained spot run](stages-workload.json) used 12 customers with up to six requests in flight. All 1,152 updates completed, producing 576 fills in 3.185 seconds with no refusals or timeouts. Throughput on this host was 361.7 updates per second. Median latency was 13.6 ms and the 95th percentile was 16.5 ms. This measures the local submit, tick and poll loop on a shared host. It cannot establish throughput on an ICP subnet.

## Scope of verification

The [local release record](stages-release.json) binds [287 source inputs](stages-sources.tar.gz) to the installed Wasm and [reviewed cases](stages-cases.json). The run passed 172 Rust tests and 96 client tests. It includes 79 installed reports covering 18 KEEP rehearsals, plus 15 workload reports. All 100 digests in the [receipt archive](stages-evidence.tar.gz) matched. The path runner changed during the initial run. We repeated the final race test, ran the overlap and drain scenarios, and checked all 51 fresh-install records before resuming the upgrade suite on the same manifest.

The seven exchange model groups reached 83 witnesses and detected 66 deliberate faults. Another 27 model checks are recorded separately. The settlement check visited 31,552 states. Its result remains conditional on 11 assumptions. The link between those models and all possible executions of the Rust implementation remains unproven.

The [ICP staging model](../verification/staging/README.md) explored 193 states across 41 schedules with 19 reached witnesses and 32 detected deliberate faults. The [reservation checks](../verification/staging/holds.py) passed six obligations, six witnesses, six fault controls and 1,282 native slice comparisons. The [staged limit model](../verification/stagerest/README.md) separately explored 243 states and 51 schedules with 30 witnesses and 42 faults. It covers the 101.101 ckUSDC hold after the first partial fill. **Only FOK staging is implemented.** The [implementation contract](../verification/stagerest/INTEGRATION.md) requires a second protected record for any resting remainder.

The [journey register](../PARITY.md) records 21 verified, 68 partial and 17 open cases. The exchange retains limits of 16 customers, 48 ordinary transfer slots, 128 working orders shared with pending stages and a 65,536-record journal. A single customer can still occupy all trading slots. The test controller can delay a publication. The selected local identities, trust in test publishers, recovery of unmatched deposits, storage growth, public asset profiles and operating controls still need work. Margin, LP, insurance, Earn, seasons, external archive and assistant journeys lack full custody coverage.

## Reproduce offline

Use the [pinned tools and cached ledger files](../exchange/README.md) and [original source fixtures](../reference/README.md). Substitute the fresh directories printed by each command. The final strict check intentionally exits 1 while incomplete cases remain.

```bash
manifest=artifacts/stages/exchange.manifest.json
export POCKET_IC_BIN="$(command -v pocket-ic)"
python3 -B reference/run.py --offline
bash multidex/verification/check.sh --check
bash exchange/check.sh "$manifest"
bash verification/paths.sh "$manifest"
python3 -B verification/record.py "$rehearsal" "$additional" "$additional/cases.json"
python3 -B verification/stages/rollback.py --check
python3 -B verification/stages/price_rollback.py --check
python3 -B verification/stages/decision_rollback.py --check
bash verification/check.sh "$core_run" "$rehearsal/design" "$rehearsal" --measure "$additional"
python3 -B verification/receipts.py results/stages-release.json results/stages-evidence.tar.gz
python3 -B coverage/check.py --require-verified
```
