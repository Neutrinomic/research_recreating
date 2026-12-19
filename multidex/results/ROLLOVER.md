# Retained trading history on the local ICRC exchange

**Release decision — hold.** All runs use local PocketIC, test principals and five valueless ICRC ledger installations. The ICP slot uses the generic ICRC fixture. No mainnet testing or deployment took place.

The [journey register](../PARITY.md) records nine locally verified cases, 79 partial and 18 open. The new decision covers **R-03 for funded spot**. Both counterparties, fee totals and permanent fill identities were checked together. The original pool fill and season change in P-06 remain unimplemented. C-05 covers an operator simulation.

## What customers can recover

| Situation | Local observation |
|---|---|
| [A burst of fills with one timestamp](../verification/rollover.mjs) | Seven batches produced 201 wallet fills in a single PocketIC tick. A different seller then made fill 202. The first page pinned the upper bound. Fill 203 occurred before reading the rest. The customer saw exactly the original 202 fills once and the new fill on the next poll. |
| [An older cancellation or export](../verification/rollover.mjs) | Chromium found the archived, filled order by key without submitting a cancellation. A filtered JSON download contained 127 archived and 76 current fills. A guest paged back through the same trade IDs without private data. |
| [An existing full installation upgrades](../verification/keep-rollover.mjs) | The previous [market image](MARKETS.md) refused order 129. After migration the same command succeeded. Three live orders retained priority. A second KEEP, new trades and a second compaction left both clients in agreement on 254 orders, 68 fills and 10,198 quote fee atoms. A pre-upgrade cancellation cutoff could not touch a later order. |
| [A customer continues reading after an upgrade](../verification/keep-fills.mjs) | Both owners recovered 320 fills, including 254 archived. A retry, changed terms and a late cancellation left both accounts unchanged. A final execution completed the original maker. The saved second page still returned fills 201 through 320, and polling after 320 returned only fill 321. All five reserve audits and ledger histories reconciled. |

The tests use independent expected amounts and check both owners' fees. The reserve API exposes the combined fee total. Proof of the stored split between individual fee recipients remains outstanding under C-01.

## How history works

The [v3 root](../exchange/src/root/memory/v3.rs) and [venue](../exchange/src/venue/memory/v3.rs) preserve the earlier memory layouts as migration inputs. The [Rechain reducer](../exchange/src/venue/reducer.rs) archives closed orders and executions as the working book fills. It retains original IDs and keys across slot reuse. The [native tests](../exchange/src/venue/tests.rs) check both swap keys after two compactions and refusal before a journal entry can commit.

- Use `order_status` for named receipts. `book` and `account_snapshot` return the working set. Clients that previously treated that set as the full history must change their read path.
- Use `account_archive` at the account revision to add earlier orders and fills in pages of up to 64 of each. Restart on a revision change. An active market can repeatedly invalidate that export.
- Use `my_fill_page` for up to 200 caller-owned executions, holding the first upper bound until the last page. Later polls can advance the bound. The global fill counter is public.
- Use `market_recent` and `market_trades` for the public tape. The chart keeps the last 100 occupied intervals. A dense market may still require extensive reads for rolling totals.

The [product specification](../MULTIDEX.md#e-resource-and-throughput-contract) describes capacity, recovery and release criteria. The [IC rollover model](../verification/rollover/README.md) compares a packed book with a permanent sequence. TLC explored 67 states, reached 19 witnesses and detected 33 deliberate faults. The model uses eight slots and a single price. Real storage conversion, fee arithmetic and larger histories have separate installed tests.

## Customer funds under pressure

The [capacity test](../verification/exit-at-limit.mjs) combined 16 funded customers, 48 occupied ordinary payment slots and 128 resting orders. An extra order and deposit request were each refused. Trading was then paused. With all orders still live, each owner requested a gross withdrawal of 19.92 ckUSDC. Each cancelled eight orders, repeated the cancellation, then withdrew the remaining 80.08 ckUSDC gross. The amount sent to each wallet excluded one ledger fee per withdrawal. Thirty-two distinct paid blocks, no extra sends on replay, exact total supply and a zero closing reserve matched. These payments were executed sequentially. This checks access under full storage, and makes no guarantee about service during sustained network congestion.

The [late order check](../verification/late-order.mjs) held back one original placement until the owner read an empty lookup. The next check found the order with 20.02 ckUSDC held. The browser then lost the cancellation response. A fresh read restored the closed receipt and 25 ckUSDC free. Three pre-cancellation responses arrived after recovery, during another test user's session and after the original user returned. The desk never reopened the order. The full sequence repeated after sign-out and reload with another key.

[LateSafety](../verification/late/README.md) explored 322 states, reached 11 witnesses and detected 14 deliberate faults. It models ordered receipt revisions, whereas the desk rejects older browser requests using a serial number. A new read with an old server result, actual provider reauthentication and certified freshness are outstanding. R-08 remains partial.

## Load and resource use

The [workload record](rollover-workload.json) covers 15 installations. Twelve short trials completed 1,152 orders and 576 fills in aggregate. The two profiled installations measured message counts separately. A fifteenth installation completed another 1,152 orders and 576 fills with 12 customers and up to six outstanding orders. All timed streams had zero refusals, timeouts and unfinished requests. The single long trial checked 96 receipts per owner, six public pages and a replay of order 7. It then completed a payout.

In that single trial the local submit, tick and decode loop took 3.16 seconds, with a median of 13.20 ms and p95 of 17.05 ms per order. The observed exchange balance change averaged 12.42 million cycles per order. Those numbers describe a PocketIC harness on this host. They establish no subnet throughput, cost ceiling or latency guarantee.

Sampled order, replay, cancel and sweep paths sent zero intercanister calls. A normal exchange payment made one ledger call and one timer self-dispatch. Wallet approvals, user transfers, reserve checks and exception paths have separate costs. The [65,536-entry journal](../exchange/src/history.rs) reserves its last 1,024 entries for recovery. Sixteen seats, unbounded archive growth and 128 simultaneous live orders shared by all four markets remain material limits. A single customer can occupy all working slots. A crossing order can be refused until a cancellation or expiry frees space.

## Verification and release

- The [manifest](../exchange/artifacts/rollover/exchange.manifest.json) pins image `cf73d87a58b012711fa2207c9f2def8d0313d0ca37b13b4939da24de67cff35b`. The [source snapshot](rollover-sources.tar.gz) retains 238 application inputs. All 38 existing method signatures were preserved and four queries added.
- The [release record](rollover-release.json) binds the [case observations](rollover-cases.json), [workload](rollover-workload.json) and [raw reports](rollover-evidence.tar.gz). The suite has 107 Rust, 40 client, six operator and 12 coverage tests. There are 34 fresh-install scenarios and 13 KEEP reports including an expected refusal. The [swap rollback fixture](../verification/route/probe.py) and the separate release-image control are additional checks.
- Seven IC design checks reached 83 witnesses and detected 66 deliberate faults. [Fourteen mapped recovery traces](../verification/traces/README.md) produced 86 checked Rust observations. The settlement proof covered 31,552 application states under 11 assumptions. General implementation correspondence remains unresolved.

Public release also needs real identity, asset and control authority, verified ledger profiles, reserve reconciliation for unassigned payments, archive replay, recovery under exhaustion and operating controls. Margin, LP, insurance, Earn, oracle, competition and assistant journeys remain outside the funded image. Simulator results cannot certify those paths for custody.

## Reproduce locally

Follow the [tool setup](../exchange/README.md). Use the pinned CLI and SDK 0.1.5, cached test ledgers, local PocketIC, Chromium, TLC and Z3. Run from the workspace root. Set `core_run`, `rehearsal` and `additional` to the directories printed by the respective scripts. Keep the recorded observations intact when rerunning checks with fresh clocks and keys.

```bash
manifest=artifacts/rollover/exchange.manifest.json
bash multidex/verification/check.sh --check
bash exchange/check.sh "$manifest"
bash verification/paths.sh "$manifest"
python3 -B verification/record.py "$rehearsal" "$additional" "$additional/cases.json"
bash verification/check.sh "$core_run" "$rehearsal/design" "$rehearsal" --measure "$additional"
python3 -B verification/receipts.py results/rollover-release.json results/rollover-evidence.tar.gz
python3 -B coverage/check.py --require-verified
```

The strict parity command returns 1 for the remaining 97 cases. It returns 2 for an inconsistent register.
