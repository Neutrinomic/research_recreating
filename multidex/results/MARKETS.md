# Local market data, private history and atomic swaps

**Release decision — hold.** All checks used local test principals and five valueless ICRC ledger installations inside PocketIC. The ICP slot uses the generic ledger fixture. There was no mainnet test or deployment. The [journey inventory](../PARITY.md) records eight locally verified cases, 80 partial and 18 open. This build adds P-05. C-05 remains an isolated operator simulation.

## What customers can check

| Journey | Local result | Boundary |
|---|---|---|
| [Return to a disconnected market](../verification/market-view.mjs) | The browser discarded missing levels. A real order was cancelled during the outage. The next read showed three asks. Eleven simultaneous fills stayed distinct, an identical repeat appeared once, a conflicting repeat stopped display and three delayed replies could not replace the chosen view. | Depth and trade history use separate reads. New fills beyond the first page’s upper bound appear on refresh. |
| [Inspect prices and sizes](../exchange/client/depth.mjs) | Seven candle intervals, exact base volumes, chart inspection and grouped depth work while signed out. Empty minutes add no fills. A grouped size copies the price of the last included level. | Empty groups and exact ask boundaries differ from the original. The desk has no oracle-seeded bars, long candle archive or liquidation map. |
| [Review an account](../verification/account-view.mjs) | Chromium showed 50 activities over five pages at four widths from 320 to 1,280 pixels. CSV and JSON included matching records across all pages. Filtering needed zero additional reads. A missed response and a late response from a previous identity could not produce a mixed export. | Changes use token units. They exclude outside-wallet fees and do not establish profit, yield or portfolio valuation. |
| [Read older withdrawals](../verification/account-pages.mjs) | The initial query returns balances, holds, orders, fills, inbox and up to 64 retired receipts. The test read 129 across three pages and two for another owner. Four stale revisions and eight invalid cursors were refused. | An unrelated trade can interrupt paging. Members can observe the shared revision. These ordinary queries cannot certify freshness. |
| [Upgrade an active account](../verification/keep-account.mjs) | The [operations build](OPERATIONS.md) held a partial order, 65 retired withdrawals and a pending payout. After KEEP another fill invalidated the earlier cursor. Old and new clients agreed on the result, including one payout and 66 retired receipts. | The release check compares all 36 existing method schemas and the Action payload. The only new methods are the queries `account_snapshot` and `account_retired`. |

For desktop and phone interaction details see the [market and history specification](../MULTIDEX.md#market-and-account-history).

## Trading and customer funds

[Four-book execution](../verification/scale-orders.mjs) covered ckBTC, ckETH, ICP and ckSOL against ckUSDC. Each book kept 101.101 ckUSDC held after the worked partial fill. Across the four books there were 28 fills, eight partial immediate-or-cancel orders, four exact-deadline expiries and ten payouts. After withdrawals the only remaining quote claims were 1,110,005 fee atoms. The actors expose combined fees. Per-fill quotes and independent arithmetic agree on the projected allocation, but this test cannot observe the two stored fee balances independently.

[All 12 directed cross-swaps](../verification/scale-swaps.mjs) preserved an unrelated 20.02 ckUSDC order hold and a 1 ckUSDC payment lock. Each pair declined a purchase short by one quote atom even with ample free quote. Six empty and six thin destination books also prevented sale. Restored liquidity did not revive the killed tickets. Forty-eight filled slices settled across three customers with 143,592 fee atoms and 137,064 surplus atoms. None of the five ledger histories changed during matching.

### What happens if a swap is interrupted?

The [local fixture](../verification/route/probe.py) copies the exact manifest sources to a disposable directory. It adds two IC traps to this copy only. The [scenario](../verification/route-trap.mjs) stops after projecting one sale and again after both legs have passed Rechain dispatch but before the IC turn returns. Fresh queries compare both owners’ accounts, revisions, reserve observations, total supplies and all ledger histories to the original state.

The first attempt to upgrade directly from that temporary directory to the pinned release was rejected by the RSX root catalog. The compiler policies included different absolute path remaps. The successful rehearsal restored the original source bytes and built the clean copy in the same temporary workspace as the instrumented build. Its Wasm digest differs from the release. The [rehearsal receipt](markets-route-trap.json) records both identities separately.

After KEEP, retrying keys 45 and 46 filled both legs once. The proceeds of 2 ckSOL at 100.10 paid the full cost of 2 ICP at 99.90, exactly 199.9998 ckUSDC. The taker's 4.98 free and 20.02 held stayed intact. The journal revision increased by one. Repeating the input added nothing and changing output by one atom returned a conflict. The [separate release control](../verification/route-control.mjs) repeated the same success, replay and conflict on the unmodified release. The [release control receipt](markets-route-control.json) records the release digest. No test hooks are present in that image.

## Evidence and limits

The [manifest](../exchange/artifacts/markets/exchange.manifest.json) covers 234 [local source files](markets-sources.tar.gz). Its SHA-256 is `61a78a0b254ea23b56d6d9b3a8c15b80e109a1cb8ce25d59b3592a89294b8e56`. The release Wasm SHA-256 is `70f8cb9901ee5e335740d45a26e9ab1953a65047cdaea71b2cf03516f820e2d4`. The [release record](markets-release.json) binds the [case observations](markets-cases.json), build, checks and [isolated workload](markets-workload.json). The [retained evidence](markets-evidence.tar.gz) contains all 42 installation and upgrade receipts, the two separate rollback receipts, 14 load receipts, the workload summary, the exchange design report and summary, and the settlement proof report. Compare all 62 files against the release record without rebuilding or extracting anything.

```sh
python3 -B verification/receipts.py results/markets-release.json results/markets-evidence.tar.gz
```

This checks file integrity relative to the supplied record. It provides no independent signature or public deployment attestation.

- 99 Rust tests, 33 client tests, six operator tests and 11 review-gate tests passed. The main release suite contains 31 fresh-install scenarios and 11 KEEP rehearsals, including one expected refusal. The rollback fixture and its release control are counted separately.
- [Market](../verification/market/README.md), [history](../verification/history/README.md) and [atomic swap](../verification/atomic/README.md) models explored 316, 501 and 87 states respectively. Together they reached 65 witnesses and detected 61 deliberate faults. [Cross-swap arithmetic](../verification/route/README.md) adds 15 Z3 proof obligations, nine witnesses and ten controls.
- Fourteen recovery traces produced 86 checked Rust observations. The settlement proof explored 31,552 application states under 11 assumptions. General correspondence to compiled code remains unresolved.
- Fourteen separate load installations completed 1,152 timed orders and 576 fills with zero timeouts, refusals or undrained requests in the timed cells. A separate full-book test rejected all 72 further admissions. Sampled order, replay, cancel and sweep paths used zero outbound calls. A normal payment used one ledger dispatch and one timer self-dispatch, excluding wallet activity. The lifetime caps of 16 seats and 128 order and fill records prevent a sustained capacity claim.

Production readiness also requires real authentication, ledger-specific assurance, durable archival replay and operating controls. Margin, LP, insurance, Earn, oracle, competition and assistant journeys remain outside the funded exchange. The [original acceptance cases](../coverage/cases.tsv) remain in the register even where custody deliberately changes a play rule.

## Reproduce locally

Follow the [tool setup](../exchange/README.md). Use the pinned SDK and CLI 0.1.5, local PocketIC, the cached ledger fixtures, Z3, Chromium and the pinned TLC jar. Run from the workspace root. Set `core_run`, `rehearsal` and `additional` to the directories printed by the first three commands. The final gate builds its own disposable trap fixture before measuring load. It can reuse a previously checked fixture by accepting its directory as the sixth argument.

```bash
manifest=artifacts/markets/exchange.manifest.json
bash multidex/verification/check.sh --check
bash exchange/check.sh "$manifest"
bash verification/paths.sh "$manifest"
python3 -B verification/record.py "$rehearsal" "$additional" "$additional/cases.json"
bash verification/check.sh "$core_run" "$rehearsal/design" "$rehearsal" --measure "$additional"
python3 -B coverage/check.py --require-verified
```

The strict command returns 1 for the remaining 98 cases. It returns 2 for an inconsistent register. Retain the original observations when repeating the checks. Fresh request keys and clock values can differ.
