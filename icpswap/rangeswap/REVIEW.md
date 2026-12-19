# What the second review changed

Four reviewers examined custody, pricing and liquidity, the RSX runtime and the service lifecycle. After the changes, two more reviewers compared the acceptance cases with the models and inspected the progress assumptions. The findings below concern the [proposed RangeSwap design](../SPEC.md#10-rsx-design-and-acceptance). The fault examples come from deliberate changes to the models. They do not establish what a live service does.

## Five failures worth keeping as regression tests

| Sequence | Failure in the control | Required rule and evidence |
|---|---|---|
| Admit Ada's request 1, advance time, finish, compact, then submit 1 with a later expiry | A second workflow starts | Remember the highest admitted number per owner permanently. Check retained requests before expiry or capacity. [Admission](proof/Admission.tla) |
| The ledger pays block 0 while a call is in flight. A history scan crashes | The saved cursor advances to 1 without saving the receipt. Forward recovery can never see that payment | Persist receipt ownership and the checkpoint together. On rollback scan again from 0. [Receipts](proof/Receipts.tla) |
| Two requests attempt equal sweeps from the same staged balance | One request takes credit for the other's transfer | Match the ledger and full request, including the memo. A wallet top-up only changes staging. [Staged](proof/Staged.tla) |
| A trader with 2 available and 2 reserved tries to spend 3 | The aggregate balances still match, but the reservation falls to 1 | Verify each owner's credit and each outstanding leg. The [bounded model](proof/Vault.tla) and [integer induction](math/Vault.smt2) catch this independently |
| Resolve the output from verified history, drain the index, then attempt KEEP while the payment callback remains live | The upgrade proceeds despite an outstanding physical call | Check the physical callback set independently of logical completion. Keep a separate business fence through restore. [Upgrade](proof/Upgrade.tla) |

Two more controls cover an old worker issuing a transfer after its authority changed and the manager refunding 5 for an entitlement bought at 3. See [Dispatch](proof/Dispatch.tla) and [Entitlement](proof/Entitlement.tla). The [evidence snapshot](evidence/design.json) includes the actual action sequences for all controls.

## When can the user expect completion?

Safety searches allow workers, peers and evidence to stop indefinitely. The three temporal checks below use the same transitions with explicit scheduling assumptions. Weak fairness means a continuously enabled action eventually makes progress. Strong fairness also covers an action enabled infinitely often in separate intervals. A fair successful commit excludes a run consisting entirely of traps. These conditions give no wall-clock bound.

| Property | What follows under the assumptions | How the control fails |
|---|---|---|
| [Progress](proof/DispatchProgress.cfg) | For one reservation with at most two policy changes or rotations, stable eligibility leads to dispatch. A calling task reaches blocked or done. Published final evidence leads to a recorded outcome. Assume weak fairness for successful preparation, send, deadline and finalization | Withhold the sender, deadline or recorder individually. A ready ticket, live call or known outcome can then remain unfinished forever |
| [ClosureAfterSend](proof/DispatchEvidence.cfg) | Add weak fairness for the ledger decision and publication of matching evidence. After dispatch, delivery or release is eventually recorded. This says nothing about when the physical callback retires | An unclear response and a private ledger verdict can persist without published evidence. The pool must keep funds reserved |
| [IndexCompletion](proof/RecordDeliveryProgress.cfg) | One immutable notification eventually receives an ACK and a business result. Assume a successful ledger turn, eventual local commits, delivery, index work, result and resolution under weak fairness. The ACK must be strongly fair across repeated attempts | With weak ACK fairness, the consumer can finish while the same notification cycles through send, receive and lost ACK forever |

The progress results are local to those models. They leave scheduling across many owners, real peer responsiveness, continuous policy changes, upgrade completion and service-wide latency open. The earlier [Settlement](proof/Settlement.tla) and [WalletSwap](proof/WalletSwap.tla) models abstract access to authentic final outcomes. The receipt and dispatch checks isolate evidence and scheduling assumptions. None of the searches composes all these actors into a single exhaustive service model.

## Design-stage journey coverage

This table records the work identified before implementation. Use [the current report](IMPLEMENTATION.md) for completed tests and remaining gaps.

Each row names the strongest present evidence. The last column is required before accepting the corresponding implementation. A fixture is a test expectation. A reachable witness demonstrates one path. An invariant checks all reachable states in its finite model. The two induction proofs use mathematical integers with a fixed set of actors and transitions.

| Journeys | Evidence today | Still to exercise |
|---|---|---|
| J1–J2 · Discovery and authorization | A1 fixtures, owner namespaces in Admission and caller checks in Staged | Canonical pair, wallet switching, trusted origins, exact consent rendering, public and private query policy |
| J3–J5 · Funding and recovery | Funding, Staged, Vault and two-owner induction | Actual Candid account bytes, ICRC-2 spender and allowance races, withdrawal subaccounts, wrong-token quota and trust policy |
| J6–J8 · Quotes and swaps | Trade, PriceStep, WalletSwap, Dispatch and [integer vectors](evidence/vectors.json) | Native Q96 equivalence across the domain, signed minima, overflow, transaction rollback, fee amendment and concurrent wallet scenarios |
| J9–J11 · LP accounting | Liquidity, selected growth and mint/burn vectors | Assisted-mint authority, 10,000-position limit, shared range claim caps, snapshot wrap, partial burns and per-asset settlement in one run |
| J12–J14 · Ownership and orders | RangeOrders, A6 price bounce and stale worker cases | Index lag, hidden pools, revocation, retries, disable and transfer races with live ownership |
| J15–J16 · Creation and return | Creation and Entitlement independently | Join manager, installer, registry and ledger under lost management results. Verify controller installation and restored wallet withdrawal |
| J17–J18 · Status and reconciliation | Admission, Settlement, History, Receipts, Vault, Dispatch and payout induction | Authenticate certificates and archives, bound logical bytes and physical storage, exercise owner pagination, holds, stale evidence and compaction across upgrade |
| J19–J20 · Revenue and export | RecordDelivery and A9 conversion fixtures | Revenue counters, quote and age gates, override audit, authenticated archive retirement, multi-frame deduplication and index rebuild |
| J21–J22 · Upgrades and retirement | Upgrade and A10 retirement fixtures | Real KEEP on populated Wasm, management reply loss, queued-reply option, backup coverage, two-asset retirement, staged balances, late deposits and registry clearance |

## Decisions carried into the next review

The requested policy reserves each promised payout immediately above its fee. Fee-sized dust remains spendable. The proposed request numbering scheme retires skipped IDs, so concurrent wallet clients must coordinate numbering. A fee change before dispatch keeps the gross reserved pending valid terms. Without authoritative evidence after dispatch, the owner sees an unresolved operation with no second send. Admitting only work with room for its completion can return a busy response before funding.

The [installed scenarios](test/rehearse.mjs) now check the wallet, vault, owner and Rechain effects of interrupted settlements. [Local measurements](IMPLEMENTATION.md#local-measurements) provide the first regression baseline. Production capacity remains unknown.
