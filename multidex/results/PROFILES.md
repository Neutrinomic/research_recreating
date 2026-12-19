# Private profiles on the local ICRC exchange

**Public release remains on hold.** The [case register](../PARITY.md) records 10 of 106 cases verified locally, 79 partial and 17 open. D-03 now covers the private profile and recent markets. The desk still uses a test identity selector. This run used five local PocketIC installations of the generic ICRC ledger, including the slot labeled ICP. All units are valueless. No mainnet testing or deployment took place.

## What changed for customers

| Action | Verified outcome |
|---|---|
| [Sign in and personalize the desk](../verification/profile-view.mjs) | At 320 CSS pixels Chromium copied the principal and backed out of a rename. At 1,280 pixels it retained the join date and short ID through five name and avatar changes. The desk disabled the button and the gateway refused a sixth attempt. Switching accounts cleared the previous customer's details on screen. Saved preferences remain in owner-specific browser storage. |
| [Recover a lost response](../verification/profile-view.mjs) | The first rename committed before the response was dropped. The desk disabled further changes, showed the recovery prompt beside recent markets and restored the stored result on check. Replaying the old revision spent no additional change. |
| [Return to a market](../exchange/client/profile.mjs) | The three most recent distinct selections appear in order. A populated account preference wins over a local fallback. An explicit valid market link survives sign-in. A later sign-in rejects an earlier response even for the same principal. |
| [Fund an account](../verification/profile-api.mjs) | A profile alone granted no funds. A pull, a direct credit and a prepared push promoted three drafts. A fourth customer received a direct credit, withdrew fully and first opened a profile after seven days. It was permanent on creation. Stale writes, invalid settings and rename limits left custody unchanged. |
| [Upgrade with outstanding business](../verification/keep-profile.mjs) | On v3 to v4 KEEP a fully withdrawn customer retained eligibility. A prepared ticket alone did not qualify. A second KEEP retained names, settings, revisions and the change limit. Only the idle draft expired. The test compared all five ledger histories. |

The [v4 root](../exchange/src/root/memory/v4.rs) adds a separate [profile owner](../exchange/src/profile/memory/v1.rs). The local [profile reducer](../exchange/src/profile/reducer.rs) checks revision and ownership. Only a committed credit through the [venue](../exchange/src/venue/mod.rs) promotes a draft. The [Takt and Rechain integration tests](../exchange/src/root/mod.rs) check both accepted and refused postings. Historical eligibility currently depends on retaining successful ordinary deposit records. A future change to recycle them must preserve that information first.

The [capacity test](../exchange/src/profile/tests.rs) fills all 10,000 temporary slots. At capacity, the oldest draft by activity can be evicted **before seven days**, with equal timestamps resolved by touch order. The clock also hides drafts after seven idle days even if cleanup has yet to run. The [Reactor driver](../exchange/src/profile/timer.rs) removed 65 tied drafts in batches of 32, 32 and 1. It left two seconds between passes. A query never renews a draft. The name is decorative and can collide across accounts. A private profile revision can reveal that other activity occurred.

## Cost of a private profile

The [earlier observation](profile-timer-before.json) and [current measurement](../verification/profile-cost.mjs) cover the same ten requests on separate local instances. The profiler reconciled each completion against the installed Wasm, including timers and callbacks. The current driver keeps the existing alarm on renewal. When an early alarm fires, it rereads the live index before expiring anything.

| Ten requests | Previous alarm behavior | Current behavior |
|---|---:|---:|
| Canister calls including timer self-dispatches | 9 | 2 |
| Exchange instructions including timer work | 27,241,729 | 12,448,201 |

The first profile used one management call for the six name choices and one timer self-dispatch. Reopening, saving preferences, five changes, the refused sixth attempt and a private read each used one execution with zero sends. The measurement excludes future cleanup and customer wallet work. The instruction counts describe this fixture alone.

## Evidence and limits

The [IC model](../verification/profile/README.md) checked 215 states per search, reached 45 witnesses and detected 33 deliberate safety faults and one stalled-delivery fault. Progress assumes fair delivery and service after writes stop. The model scales the draft limit to two and the sweep batch to one. It leaves randomness, deployed identity and general correspondence to Rust unresolved.

The [direct-swap design](../verification/direct/README.md) is a separate step toward D-21. Its 81 bounded states, 19 witnesses and 20 fault controls cover protected budget buys and exact sales. Three [native arithmetic tests](../verification/direct/amounts.test.mjs) compare expected fills and fees with desk pricing. Direct swaps between a base and ckUSDC have no installed endpoint in this build. The [twelve directed pair checks](../verification/scale-swaps.mjs) concern cross-swaps between two base assets.

The [installed case record](profiles-cases.json) includes a 16-owner exercise with all 48 ordinary transfer slots occupied and 128 live orders. The customers completed 32 withdrawals. The four-book scale test executed 28 fills, eight partial orders, four expiries and ten payouts. It observed zero ledger writes while trading. The history test exported 203 fills, including 127 archived. These cases do not establish continuous availability when the journal fills.

During the first combined run, PocketIC rejected a tick with HTTP 409 while the browser and test assertions shared one replica. The runner stopped and discarded that run for release purposes. The [local harness](../exchange/test/replica.mjs) queues individual replica operations and preserves errors without repeating a tick. The two [regression tests](../exchange/client/replica.test.mjs) cover the RSX and standard PocketIC tick paths. The combined suite was rerun on the same Wasm with a fresh manifest.

## Installed build and workload

The [build manifest](../exchange/artifacts/accounts/exchange.manifest.json) identifies Wasm `e4f96d974615a4f4810f36ef1cddd6ca0a0295a69777a8115efa0cf362d1c2df`. The [release record](profiles-release.json) binds the [250 application inputs](profiles-sources.tar.gz), 94 verification files and [72 retained reports and receipts](profiles-evidence.tar.gz). The previous [rollover build](ROLLOVER.md) retains its own evidence. The wire comparison found 42 unchanged methods, three new updates and one new query.

* The suite passed 117 Rust tests, 52 Node tests for the client and harness, six operator tests and 13 coverage tests. All 37 fresh installations and 14 KEEP rehearsals passed. All 28 reviewed scenario reports match this run.
* The seven exchange IC design checks reached 83 witnesses and detected 66 deliberate faults. Fourteen [recovery traces](../verification/traces/README.md) produced 86 checked Rust observations. The settlement proof covered 31,552 application states with **11 open assumptions**. General implementation correspondence remains unresolved.
* The [workload record](profiles-workload.json) covers 12 short trials, one sustained trial and two traced installations. With six requests outstanding, the sustained trial handled 1,152 orders and 576 fills across 12 customers without refusal, timeout or pending work at the end. All five ledgers reconciled. The 3.27-second local submit, tick and decode loop averaged 352 updates per second, with 13.70 ms median and 18.22 ms p95. Exchange balance change averaged 12.42 million cycles per order. The clock stayed fixed. These host measurements cannot establish subnet throughput or a production latency guarantee.
* Sampled orders, cancellation, expiry sweeps and replay sent zero calls. A normal pull or withdrawal sent one ledger call plus one timer self-dispatch. Wallet approvals, receipts, audits and recovery incur separate costs.

The [strict parity check](../coverage/check.py) returns 1 for 96 cases without full local evidence. Public readiness still requires real authentication, asset and governance configuration, treatment of unassigned funds, independent reconciliation, and recovery and restoration at capacity. The 16 customer seats, 48 ordinary transfer slots, 128 working orders and finite journal still constrain service. Margin, LP, insurance, Earn, oracle, competition and assistant workflows have no equivalent funded release here.

## Reproduce locally

Follow the [tool setup](../exchange/README.md) with the pinned CLI and SDK 0.1.5. Run from the workspace root with the cached ledger fixtures, local PocketIC, Chromium, TLC and Z3. Set `core_run`, `rehearsal` and `additional` to the directories printed by the corresponding scripts. A fresh run uses new clocks, request keys and names. Keep the retained observations intact.

```bash
manifest=artifacts/accounts/exchange.manifest.json
bash multidex/verification/check.sh --check
bash exchange/check.sh "$manifest"
bash verification/paths.sh "$manifest"
python3 -B verification/record.py "$rehearsal" "$additional" "$additional/cases.json"
bash verification/check.sh "$core_run" "$rehearsal/design" "$rehearsal" --measure "$additional"
python3 -B verification/receipts.py results/profiles-release.json results/profiles-evidence.tar.gz
python3 -B coverage/check.py --require-verified
```
