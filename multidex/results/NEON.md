# MULTI/DEX review and verification

19 December 2026 · Local PocketIC installation with five test ledger principals

**Keep public custody on hold.** The current exchange improves payment recovery, reserve protection and order review. The [journey register](../PARITY.md) still has 84 partial and 22 open cases. No row has met its full verification criteria. The local identity selector, bounded storage and unsupported product lines remain material release constraints.

## Independent review

Three read-only Antigravity Neon reviewers ran at the provider's highest effort, reported as `gemini-4-neon-xhigh`. They examined the [recovery candidate](RECOVERY.md), Wasm `c746918a…`. Some desk and proof files were changing during review. These opinions do not certify the revised implementation.

| Review | Recommendation I prioritized | Decision |
|---|---|---|
| Neon review of custody safety and customer recovery | Retain space for withdrawal decisions and keep authenticated evidence ahead of late refusals. Stop one customer drawing a short ledger down before others. | The journal now budgets terminal and callback records. Rechain also records the freeze. Refusing an already queued payout cannot unwind it. |
| Neon review of user journeys and safe trading UX | Keep cancellation working through wallet outages, show crossing and fee risk, and let customers recover without authorizing another payment. | Reworked review, payment status, allowance revocation, swap depth and keyboard access. Added installed browser cases. |
| Neon review of ICP proofs, fairness and operational usability | Prevent one stalled peer from exhausting every payment slot. Let an operator finish an abandoned evidence check. Bind fresh tests to the actual build. | Added owner and ledger caps, restricted overdue checks and per-asset audit validation. Rebuilt and tested the same candidate with both old and current clients. |

The separate [RangeSwap comparison](ICRC-COMPARISON.md) explains the owner inbox, fee checks and the differences between a pooled reserve and a caller-specific staging account.

## How the decisions were tested

| Scenario | Expected decision and evidence |
|---|---|
| A customer prepares at the old 130-record boundary | Refuse before locking. Previously admitted withdrawals still cancel. The [journal tests](../exchange/src/history.rs) cover dispatch, deficit responses and 64 protected intermediate pages. The [model](../verification/journal/README.md) includes the old rule as a negative control. |
| A ledger refusal races verified evidence | Keep the lock through Takt posting. The [native Takt tests](../exchange/src/root/mod.rs) check both transfer directions, stale callbacks, payout deficit, block zero and a full journal. Typed Rechain refusals stay recoverable. A permanently full journal must not cause an endless timer trap. A retained Takt failure can expire, so reconciliation still depends on ledger evidence. |
| Two customers have more claims than the reserve | With 5 owed and only 2 left, block both payout launches, including already prepared ones. Preserve the healthy ckBTC exit, cancellation, recovery and posted credits. [The installed deficit case](../exchange/test/deficit.mjs) also checks a one-atom shortage and a pending direct deposit blocking repair. |
| The controller attempts to reopen | Require restored backing and no uncertain payments or prepared direct deposits on that ledger. Clear each freeze separately, then require manual reopening. [Three consecutive KEEP upgrades](../exchange/test/frozen-keep.mjs) check both freeze causes, a partial repair and a single eventual payout. |
| A payment changes while the controller awaits a balance | In the [same-tick test](../verification/audit-race.mjs), cancellation invalidates the USD read. The BTC read reflects both committed revisions and freezes on shortage. The API exposes the final revision. The test does not observe the precise start of the BTC read. |
| A ledger stops | [Seven unresolved USD sends](../verification/pressure.mjs) leave room for a BTC exit. A second stalled ledger can fill the eighth slot. All eight same-key retries settle once after recovery. Six pending sends per owner and seven per ledger bound individual occupancy. They do not guarantee service under many failing peers. |
| The owner does not return | The controller may [advance an overdue page](../verification/rescue/README.md) after the full waiting period. The [installed history test](../verification/pull-recovery.mjs) resolves equal keys for different owners. It tests a missing archive and a same-amount ordinary direct transfer that previously blocked a pull scan. No caller selects the outcome. |
| An order hold expires as the user swaps | [The installed test](../verification/swap-expiry.mjs) rejects insufficient free funds one millisecond early. Both fills occur at the exact cutoff. A failed admission rolls back cleanup, a killed route releases the expired hold and replay has no further effect. All three reserves reconcile. |
| Wallet response is missing | [Browser recovery](../exchange/client/lost-block.mjs) rejects an incorrect block and verifies the paid one after expiry. [Retry](../exchange/client/retry-check.mjs) restores a pending withdrawal after the tab forgets the key. It uses the original time, key, fee and destination without another approval. |
| The approved amount changes | [The revocation check](../exchange/client/allowance-check.mjs) rejects stale terms without charging a fee. The customer can allow expiry or explicitly pay once to revoke. The [fee preflight case](../exchange/client/fee-check.mjs) simulates changed and missing wallet fee responses and a one-atom funding shortage. |
| An order could fill at an unintended price | [The desk](../exchange/client/installed.mjs) checks the crossing warning, side-switch reset, withdrawal maximum and swap proceeds after both fees. A shortfall at the limits is advisory because price improvement can still cover it. [Keyboard checks](../exchange/client/accessibility.mjs) include narrow screens, forced colors, focus return and persistent review actions. |

## Where I kept stricter rules

* A lost reply can represent a committed instruction. The desk retains a block on new submissions for that identity until a receipt or definitive refusal is known. A user can still check other durable transfers and cancel orders. A missing receipt alone cannot establish that the exchange never received the request.
* Recovery still uses eight-row pages. Larger pages, ledger checkpoints and archive pagination need a new proof of coverage, compatibility with existing cursors and measured reply bounds. The journal protects at most 520 rows per scan including the terminal page. Longer histories can outgrow the remaining budget.
* The local design has a single sender. A second send mechanism in Takt or a timer would require a coordinated transition of pending payments. Reactor currently runs local continuations without external peer routes.
* A confirmed deficit blocks affected withdrawals. A healthy audit cannot identify all unassigned payments. Do not treat restored numerical backing as independent proof that every receipt belongs to the right customer.

## Evidence and limits

The release uses [this manifest](../exchange/artifacts/current/exchange.manifest.json), Wasm `10c5b3f1a3399405b8f96ec4c6414cddfe0db1a0cd6e62882d0dc4aea048f391`. See [machine-readable results](neon-release.json) and the [workload record](current-workload.json). The first upgrade attempt exposed a response compatibility regression. Existing Wire clients could not decode additional fields. New methods `wallet_status` and `reserve_status` preserve the older reply formats. The [changed-image rehearsal](../exchange/test/bridge.mjs) reads the upgraded data using the original bindings as well as the new ones. The initial recovery test also used the legacy method for data present only in the extended audit. It now calls the new method. The compiler advises that an ordinary Boolean list uses one byte per element. The new status response has exactly five flags.

* The final local gate passed 81 Rust tests, 10 JavaScript tests, 16 installed scenarios, six upgrade rehearsals and 14 load installations. It checked the digest of each of the 197 local source files in the release snapshot. The [route suite](../verification/paths.mjs) exercised eight direct directions and twelve ordered cross-market paths between the five test assets. Separate arithmetic checks passed 15 proofs, nine witnesses and ten controls.
* The [exchange ICP checks](../exchange/verification/ic-models.json) cover seven bounded claims, 83 reachable witnesses and 66 fault controls. The companion [repair checks](../verification/freeze/summary.json) and [journal, lane and operator checks](../verification/auxiliary.json) add 35 witnesses and 35 fault controls. Separate claims do not compose into a proof of the deployed system.
* Native replay checks 14 ordered recovery traces and 86 observations. External events and rollback are supplied by the [driver](../verification/traces/README.md). The settlement proof remains conditional. Forcing a payment callback trap on the installed Wasm and proving durable recovery through that trap remain outstanding.
* The desk is a local wallet bridge. There is no public identity, signed client consent or authorized production configuration. The five ledgers use a single generic ICRC release. Real ICP, larger token amounts and different archive schemas need separate profiles and independent tests.
* Public operation needs scalable durable state, measured reopening at high occupancy, changed-schema migration, recovery of unmatched deposits, independent reserve reconciliation and supervised emergency controls. The 16 seats, 48 ordinary transfer rows, 128 orders, 128 fills and private journal are finite. Margin, LP, Earn, insurance, oracles, seasons and other legacy features cannot use these custody balances.

## Short local workload

The [measurement harness](../exchange/measurement/README.md) ran separately after the rehearsal. Each row pools three fresh installations with 96 timed orders and 48 fills per installation. All 1,152 timed orders completed with 576 fills. No timed order was refused, left pending or timed out. These are elapsed times on the local PocketIC runner. They cannot establish production subnet throughput or sustained service beyond the fixed order table.

| Customers | Outstanding requests | Updates/s | Fills/s | Median ms | p95 ms | Trial range, updates/s |
|---:|---:|---:|---:|---:|---:|---:|
| 2 | 1 | 193.2 | 96.6 | 4.95 | 6.68 | 176–212 |
| 2 | 6 | 349.7 | 174.9 | 12.90 | 16.28 | 330–362 |
| 12 | 1 | 171.9 | 86.0 | 5.77 | 7.45 | 161–194 |
| 12 | 6 | 253.4 | 126.7 | 16.16 | 28.65 | 188–308 |

The 12-customer run averaged 10.31 million cycles per timed update. In the 12-customer profile a late crossing order used 2,079,761 instructions, including 1,840,000 attributed to pages. Reducing whole-state copying is a high priority. All 72 separate full-table requests were refused as expected. None of those refusals enters the timed throughput.

Both profiled populations recorded zero call dispatches on the sampled book reads, local orders, fills, cancellations and sweeps. Each sampled pull or payout showed one ledger dispatch and one timer self-dispatch. Wallet calls are separate. The [release verifier](../verification/release.py) now checks those counts and the timed population matrix. Diagnostic tracing can truncate stack details. Neither profile measures a long-running production node.

## Reproduce the release check

The [197-file source snapshot](current-sources.tar.gz) contains the project-owned inputs under the exchange directory, excluding build outputs. The manifest has no Git commit. The input hashes and receipts are local provenance. For each new build rerun all checks and retain the new manifest and output directories. The [application instructions](../exchange/README.md#what-to-verify) cover dependencies and the [supplemental runner](../verification/paths.sh) exercises six installed scenarios.

This workspace used the following output directories. The core and separate design runs are checked against their reviewed inputs. The rehearsal also contains an independent fresh exchange design run. The combined command reruns the route arithmetic, supplemental ICP models, inventory tests and recovery trace projections.

```bash
bash verification/check.sh \
  multidex/target/check.5oLDzAYC \
  exchange/target/desk-design \
  exchange/target/rehearsal.e5LOWS9O \
  exchange/target/exchange-load-hH3ZJo \
  exchange/target/paths.Cy7TLAAT
python3 coverage/check.py --require-verified
```

The last command is a separate public parity gate. It currently returns 1.
