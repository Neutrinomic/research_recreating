# RangeSwap design review

This document records the initial design baseline. See [the implementation report](IMPLEMENTATION.md) for current behavior, additional models and release blockers. The first local slice used a single local concentrated-liquidity pool, two deterministic ICRC ledger peers and a test consumer of the pool's recorded activity. A trader previews an exact input, chooses a fill policy, funds a trade and can return later to inspect every payment. See [the full service spec](../SPEC.md) for all 22 journeys.

## Initial implementation boundary

Seed one pair and a funded range directly in the local fixture. The [review record](REVIEW.md) maps all journeys to the available evidence and remaining work. Support quotes, direct trades from unused balances, staged ICRC-1 and allowance-based ICRC-2 funding, unused withdrawal, individual operation status and ICRC-3 reconciliation where available. Require a fresh decision against current liquidity. Offer full-only by default and make partial execution explicit. Immediate reservation above fee and spendable dust are confirmed product decisions. Measure locally before choosing throughput or latency targets. Proposed safeguards include increasing request numbers per owner, capacity reserved for completion, and separate proof for each transfer. Keep funds held when a fee has changed and the original terms can no longer be sent.

For a concrete acceptance run, start at tick 0 with liquidity 1,000,000 in [−60,60) and pool fee 3,000 ppm. A trader permits a partial fill of 4,000. The expected fill spends 3,015 for 2,995 gross. The pool atomically reserves that output and 985 input. With transfer fees of 3 out and 2 in, the wallet receives 2,992 out and 983 back. If the refund arrives first, the output stays reserved. If the ledger paid but the reply vanished, match the saved transfer to verified evidence before closing it. The trader cannot spend that reservation again. A full-only instruction after funding would instead lead to a gross refund of 4,000.

The [proposed Takt flows](design/proposed-workflows.html) separate trade decision from payment. The locked generator validated both graph documents. A durable handoff admits one payment execution per eligible leg. Rechain records accepted local decisions across the Store owners. Reactor runs the shared scheduler and carries ordered Wire messages to the activity consumer. The pool speaks Candid to external ICRC ledgers. Replaying a record must never issue a payment. The [generated Rust bindings](src/workflows/mod.rs) and [trace checks](tools/qualify.py) exercise these paths.

The original models cover selected rules for subsequent increments, including LP ownership, automatic orders, paid creation, conversion and governance. A public deployment and migration of real funds are outside this prototype.

## Design evidence

The [verification plan](proof/verification.toml) passed with status `design-checked` on CDK RSX 0.1.5, IC target and ICRC library enabled. TLC checked 17 safety models and three conditional progress claims. It reached 96 requested safety paths and detected all 22 deliberate faults, including five violations of progress. The safety searches covered 18,035 distinct states summed across runs. The progress runs revisit two of those models and are excluded from the state and witness totals. Each count below belongs to its own model. [Machine-readable evidence](evidence/design.json) lists the loaded modules, configuration hashes and action sequences. [Rerun instructions](README.md#reproduce-the-app-design-checks) include both workflow checks.

| Model and acceptance cases | States | Witnesses | Scope and fault caught |
|---|---:|---:|---|
| [Funding](proof/Funding.tla) · A2, A8 | 82 | 5 | One approved pull of four, revocation, conflict, duplicate request and lost reply. Caught double credit on repeated evidence |
| [Admission](proof/Admission.tla) · A1, A8 | 10,705 | 7 | Two owners, three request keys and four history slots. Caught renewed expiry reopening a compacted request |
| [Staged](proof/Staged.tla) · A2 | 1,296 | 8 | Two requests compete for 102 staged atoms. Caught the wrong request claiming a sweep when memo matching was omitted |
| [Trade](proof/Trade.tla) · A3, A4 | 264 | 5 | Two four-unit requests share five or six units of capacity. Caught a second trader relying on the original quote |
| [PriceStep](proof/PriceStep.tla) · A3, A4 | 1,080 | 5 | Both directions at Q=16, fee 1/10, three prices, three liquidity levels, ten inputs and three minima. Caught rounding output up |
| [WalletSwap](proof/WalletSwap.tla) · A4, A8 | 49 | 5 | Two ledgers, a four-unit pull, a two-unit fill or full refund, late payment, Rechain replay and Takt deadlines. Caught closing both legs on the first receipt |
| [Settlement](proof/Settlement.tla) · A8 | 538 | 6 | Two reserved payments of two with fee one. Hold, restart, rejection, late commit and competing spend. Caught release on timeout |
| [History](proof/History.tla) · A8 | 54 | 5 | Two ICRC-3 blocks, one archived, including block zero. Caught accepting a different payment with the same amount and recipient |
| [Receipts](proof/Receipts.tla) · A8 | 1,123 | 7 | Two equal payouts, foreign and alternate-source receipts, one interruption. Caught checkpoint advance without evidence |
| [Vault](proof/Vault.tla) · A2, A8 | 110 | 6 | Two owners, pool inventory, credit, locked input, dust and pending payouts. Caught a spend from reserved funds despite balanced totals |
| [Dispatch](proof/Dispatch.tla) · A1, A8 | 568 | 6 | One reservation and up to two authorization changes. Caught dispatch with an obsolete ticket |
| [Liquidity](proof/Liquidity.tla) · A5 | 366 | 4 | Three IDs and two adjacent ranges. Caught clearing a shared tick with zero net but positive gross liquidity |
| [RangeOrders](proof/RangeOrders.tla) · A6 | 523 | 5 | Seven ticks, both directions, cancellation, trap and stale worker. Caught a burn without rechecking the price |
| [Creation](proof/Creation.tla) · A7 | 380 | 4 | Two prepaid creators for one key. Caught publication twice when a late installer result followed timeout |
| [Entitlement](proof/Entitlement.tla) · A7 | 250 | 5 | Issuance, consumption, return, lost replies and repricing. Caught a return at the new price |
| [Upgrade](proof/Upgrade.tla) · A10 | 580 | 8 | One populated KEEP with an index exchange and two payments. Caught installation with a live physical callback |
| [RecordDelivery](proof/RecordDelivery.tla) · A8, A9 | 67 | 5 | One ICRC-1 payout, replayable Rechain record and Reactor delivery to an index. Caught treating an ACK as the Takt business result |

One fault trace placed an upper order at tick 0, selected it at 180 and let price fall to 0 before the worker ran. The faulty worker closed it as filled. The proposed worker returns it to the resting book. In a separate trace a ledger paid after worker restart. Reconciliation confirmed that payment before the other leg completed. These examples show why status must distinguish selection, reservation and delivery.

The [progress checks](REVIEW.md#when-can-the-user-expect-completion) establish dispatch, classification and recording under fair local work. Eventual closure after sending also requires a final ledger verdict and accessible evidence. A separate index check needs eventual acknowledgement across retries. The failed controls show exactly where a user could wait forever.

The [payout and shared vault inductions](ARITHMETIC.md) passed 12 and 13 Z3 checks respectively, including witness paths. Amounts and finite histories are unbounded under each model's assumptions. The two fault controls caught premature release after timeout and spending a reservation. The SDK reference runs loaded all 92 TLA+ files and exercised all 14 SMT-LIB sources in the exported IC kit with ICRC. Their reports cover [IC services and ICRC examples](REFERENCE.md), [shared protocol and owner cases](SHARED.md) and [arithmetic](ARITHMETIC.md). The inventories are [IC](evidence/ic.json), [shared](evidence/shared.json) and [SMT](evidence/arithmetic.json). A loaded module alone says nothing about unexercised operators or their use in a deployed swap.

## Limits

The [independent oracle](tools/check_vectors.py) reproduces Q96 fixtures and selected boundaries. The application tests exercise Rust arithmetic, ledger replies and installed workflows. The model-to-execution evidence is conditional on the mappings, observed histories and environment. Eventual completion requires scheduling, policy eligibility, responsive ledgers and authoritative evidence. No timeout establishes that a payment did not occur.

The [implementation report](IMPLEMENTATION.md) records local measurements, tested upgrade boundaries and work that remains before release. See [the design review](REVIEW.md) for why these controls matter.
