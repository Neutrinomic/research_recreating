# Local acceptance on pool C15 and registry V7

**Every [specification journey](../../../SPEC.md) has at least one current exercise.** The [first run](run-5w_ubhss/) and [repeat](run-fhlbkfcj/) each installed 22 scenarios in isolated, loopback-only PocketIC instances. Both matched on the checked financial outcomes, installed module hashes, submitted ticks and log contents after normalizing the report paths and archive creation timestamps. Each batch submitted 4,890 PocketIC ticks. Cases overlap. The [machine-readable matrix](evidence.json) identifies the scenarios supporting each journey.

The runs used [pool C15](../protocol-claims/target/exact/fresh/rangeswap.manifest.json), [registry V7](../protocol-claims/registry/target/exact/build/registry.manifest.json), [receiver V5](../fees-v5/target/exact/build/fees.manifest.json) and [catalog V2](../../target/index/catalog-growth-v2/build/catalog.manifest.json). The registry is the primary install in 20 scenarios. The receiver is primary in `delivery` and `market`. Those two use all four services. A peer in `delivery` also runs the C15 image as a Reactor consumer.

The two [cached DFINITY ledger modules](../../test/official/release.mjs) dated 2026-03-09 and 2026-02-02 run locally in `official`, `receipts`, `history` and `owner`. The route case pairs the March ledger with a fixture. Creation payments use the fixture ledger throughout. No calls to a public network or external wallet are needed.

## Acceptance by journey

The links here point to the first run's logs. Every directory also includes the matching CLI report. The campaign checks those reports separately from the outcomes printed by the scenarios.

| Journey | Observation on the current builds |
| --- | --- |
| J1 Discover | The [catalog](run-5w_ubhss/market/cli.log) resolved reversed ledgers to one creation. The [wallet](run-5w_ubhss/trader/cli.log) distinguished equal symbols and rejected the wrong spacing. |
| J2 Authorize | [Consent](run-5w_ubhss/consent/cli.log) covered both ICRC-21 displays and six creator methods. A [signer change](run-5w_ubhss/identity/cli.log) invalidated the pending review. |
| J3 Fund | A [staged credit of 98 and a pull of 100](run-5w_ubhss/route/cli.log) gave the owner 198. Reconnection after an unreadable admission reply sent no second pull. |
| J4 Withdraw | A [subaccount received 2,993](run-5w_ubhss/trader/cli.log). The 2,995 gross stayed reserved until the matching block was reconciled. |
| J5 Recover a wrong token | The [two generations](run-5w_ubhss/returns/cli.log) each returned 96 of 100 foreign atoms. Blocks 3 and 4 could only resolve their own generation. |
| J6 Preview | The [4,000-atom quote](run-5w_ubhss/trader/cli.log) required explicit partial execution before submission. |
| J7 Spend unused funds | The [direct trade](run-5w_ubhss/trader/cli.log) consumed 3,015 including 10 in fees, retained 985 and credited 2,995. |
| J8 Pay from the wallet | An [ICRC-2 swap](run-5w_ubhss/official/cli.log) checked a partial fill and refund. With fee 3, residuals [2](run-5w_ubhss/below/cli.log) and [3](run-5w_ubhss/equal/cli.log) stayed available. [All 4](run-5w_ubhss/above/cli.log) were reserved and paid 1 net. |
| J9 Open or add liquidity | The [creator](run-5w_ubhss/handoff/cli.log) seeded a restricted pool. A [different LP](run-5w_ubhss/positions/cli.log) accepted 666,201 after a price move against a 661,023 minimum and increased liquidity. |
| J10 Check and claim income | The [LP](run-5w_ubhss/positions/cli.log) checked a subaccount receipt and zero remaining income. The [market](run-5w_ubhss/market/cli.log) separated LP fees from protocol income. |
| J11 Reduce or close | A [stale reduction](run-5w_ubhss/positions/cli.log) left the position intact. A fresh request reduced it, the fee refusal returned 3,451 and a later full close succeeded after retirement. |
| J12 Find or transfer | A [lost transfer reply](run-5w_ubhss/positions/cli.log) advanced the approval version once. Both owners' position lists were read again. |
| J13 Place and monitor | A [one-sided order](run-5w_ubhss/positions/cli.log) locked its position against transfer. |
| J14 Cancel and close | [Cancellation](run-5w_ubhss/positions/cli.log) removed the position. When [execution won the race](run-5w_ubhss/replacement/cli.log), request 4 invalidated both outstanding plans. |
| J15 Create | [Decimal checks](run-5w_ubhss/creator/cli.log) rejected a stale scale. The [signed activation](run-5w_ubhss/handoff/cli.log) used exact Wire bytes. [Provisioning](run-5w_ubhss/owner/cli.log) installed the 3,825,182-byte pool in eight chunks. |
| J16 Return an unused passcode | [Repricing to 5](run-5w_ubhss/identity/cli.log) preserved the original 3-atom credit through recovery. The [overlapping prompts](run-5w_ubhss/overlap/cli.log) resumed the accepted request. |
| J17 Resume from activity | [Two wallet views](run-5w_ubhss/trader/cli.log) rejected a stale page after recovery. [Archived evidence](run-5w_ubhss/owner/cli.log) credited 100 while 198 stayed reserved. |
| J18 Investigate | [Block 5](run-5w_ubhss/receipts/cli.log) settled once through archive recovery with 22 negative controls. The [manager](run-5w_ubhss/manager/cli.log) retained three treasury outcomes. |
| J19 Collect revenue | The [scheduled receiver](run-5w_ubhss/delivery/cli.log) obtained 9 after a fee of 2. C15 showed the original gross credit of 11. |
| J20 Export activity | [Reactor delivery](run-5w_ubhss/delivery/cli.log), catalog indexing and private acknowledgement advanced independently. A [separate archive](run-5w_ubhss/history/cli.log) matched nine paid legs and rejected an altered acknowledgement. |
| J21 Govern and upgrade | [Six governance batches](run-5w_ubhss/manager/cli.log) exercised controller drift, role separation, modes and retirement. The [separate registered KEEP](../protocol-claims/target/batch-w2554njy/checks/keep/claims.json) preserved a seven-atom hold across C14 → C15 and delivered four after the fee. |
| J22 Retire | [Retired and replacement pools](run-5w_ubhss/returns/cli.log) kept six returns distinct and blocked clearance. The [retired LP](run-5w_ubhss/positions/cli.log) could still close. |

## When export and payment finish at different times

In [the new delivery scenario](delivery.mjs), one 20,000-atom trade earned a protocol credit of 11. The timer delivered 9 to the receiver and the public log retained 11. With Reactor paused, one frame was in its inbox, zero fills were applied and zero confirmations had arrived. Two catalog ingests counted the fill once. The private controller rejected a different creation number, then acknowledged the six correct records twice. Both actions left Reactor pending. Resumption applied one fill and advanced confirmation to one. Neither the repeated acknowledgements nor resumption changed any monitored ledger balance or claim entry.

The [RSX plan](proof/verification.toml) passed [11 checks](target/proof-npent3x4/checks/report.json), including a separate [installed repeat](target/proof-npent3x4/checks/installed/cli.log). The [bounded TLA+ model](proof/IndependentDelivery.tla) explored 50 distinct states and reached [six witnesses](model.json). [The paused witness](target/proof-npent3x4/checks/delivery-OK/NeverIndependent.log) ended with catalog and private acknowledgements complete. All eight intentional faults violated the expected invariant, including [premature confirmation](target/proof-npent3x4/checks/delivery-Frame/Safety.log). The model starts after one successful settlement and abstracts the external exporter. It excludes signing, decoding, timing, arbitrary failure and eventual progress. It does not prove that the Wasm refines the model.

## Reproduce in the prepared local workspace

First inspect [the entry point](recheck.sh), [campaign](campaign.py), [checked inputs](pins.json), [scenario adapters](run-5w_ubhss/adapters/), [proof runner](proof_run.py), [result checker](verify.py), [model checker](model_check.py) and [altered-record tests](test_verify.py). Use the existing absolute paths, Linux user namespaces, Bubblewrap, Python 3.12, Java 21, TLC 1.7.4, RSX CLI 0.1.5, Node 24, PocketIC and preinstalled dependencies. The [checksum list](SHA256SUMS) covers the retained source and results. The scenario runner additionally checks 120 file pins, 14 module paths and 14 generated adapters, including the two Wasm manifests and their runtime bindings.

From `rangeswap/`, verify the saved runs or repeat the installed campaign and model checks.

```sh
bash services/journeys15/recheck.sh
bash services/journeys15/recheck.sh --fresh
```

The first command compares the saved reports and observations and rejects 35 changed copies in memory. The second runs a new 22-case campaign, checks it against both baselines, invokes `cdk-rsx proof doctor` and `proof check --offline`, then checks the additional installed delivery case. Fresh runs use new directories. Only disposable journals and reports are writable in the private test namespaces. The [initial attempt](target/first-import.log) stopped when the historical returns path could not resolve the local PocketIC package. [The wrapper](returns.mjs) selects the already installed SDK. Neither completed baseline includes that interrupted run.

The [documented command](target/repeat.EU0zAtFs/campaign.log) reproduced the [22 outcomes](target/repeat.EU0zAtFs/replay.json) in a [third campaign](run-8u2evzp4/) and passed the [11 RSX checks again](target/proof-zbv3xqb2/checks/report.json). Across all three complete campaigns and two separate delivery checks there were 68 successful local installations of the scenarios. This total counts repetitions.

The [adapter generator](campaign.py) updates image paths, exact hashes, diagnostic labels and one temporary journal path. The historical files stay read-only. Report paths can therefore name earlier scenario locations. Locate the exact mounted bytes under the run's `adapters/` directory and compare their hashes with the report. The [monetary checks](verify.py) compare the current runs with previously observed payouts, credits, receipts and holds. The delivery case separately requires the observed indexes to agree with the charged and received amounts. The new image size changes the provisioning byte count.

## Release limits

These are local exercises of particular paths. The [263-method inventory](../../../PARITY.md) remains historical and includes partial, changed and open contracts. The registered upgrade, downgrade rejection and longer history checks belong to the [earlier C15 campaign](../protocol-claims/README.md). The [larger order book](../upgrade14/orders/README.md), [renewed withdrawals](../upgrade14/renewed/README.md) and [catalog upgrade](../catalog14/continuity/README.md) remain previous-build coverage. This campaign neither establishes production capacity nor verifies every fee route, recovery budget, ledger behavior or operator action. Uncertain effects can remain held. No mainnet testing took place.
