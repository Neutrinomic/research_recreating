# RSX and IC protocol reference checks

TLC 1.7.4 completed **22 positive checks** and detected the expected violation in **5 deliberate faults**. The union of TLC's semantic module inventories covers all **32 TLA+ modules** under `verification/proofs` in the IC kit exported by CDK RSX 0.1.5.

These results describe the SDK's finite examples. They establish no equivalence between a RangeSwap implementation and the examples. The SDK's `Order` describes shipment after payment, and `Settlement` models a vault. RangeSwap's own claims belong in [the application plan](proof/verification.toml).

## Reproduce

From the app directory, set `TLC_JAR` to an absolute path for the [TLA+ tools 1.7.4 JAR](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4). Use Python 3.11+ and Java 21. Run the export once if `target/full-kit` is absent.

```sh
cdk-rsx model export --target ic --standard icrc target/full-kit
python3 -I -B tools/check_shared.py
```

[The runner](tools/check_shared.py) verifies the JAR and a digest over the 32 model files and 15 configuration files before staging them in fresh directories. It invokes only TLC and prints a fresh `target/shared-checks-*` directory. Its `summary.json` lists the input digests, actual modules loaded per case, checks, controls and state counts. The directory includes each configuration and TLC log. A different kit or an unexpected counterexample fails the run.

## Positive checks

Each count is the number of distinct states in that particular TLC search. State spaces overlap across runs. Paths below are relative to `target/full-kit/verification/proofs/`. The first 14 rows use the distributed configurations unchanged.

| Configuration | Distinct states | Model and focus |
|---|---:|---|
| `async-delivery/AsyncDelivery.cfg` | 262 | IC call slots, Reactor acknowledgments, Takt uncertainty and at-most-once effects |
| `async-delivery/Order.cfg` | 346 | Confirm payment before shipping |
| `async-delivery/Progress.cfg` | 238 | Classification under fairness and nontrapping cleanup |
| `delivery-induction/Base.cfg` | 1 | Initial state satisfies the strengthened delivery invariant |
| `delivery-induction/Step.cfg` | 576 | Closure over candidate invariant states, including potentially unreachable states |
| `ic-protocol/CallTurns.cfg` | 144 | Local atomicity, peer commits, callbacks and timer recovery |
| `ic-protocol/DeliveryCluster.cfg` | 43,931 | Three jobs, two peers and capacity four, including upgrade recovery |
| `ic-protocol/NativeCallbacks.cfg` | 280 | Attempts, physical tickets and winning callback |
| `ic-protocol/PriorityAcks.cfg` | 306 | Two lanes, retained frame contents and acknowledgment prefixes |
| `owner-indexes/Directory.cfg` | 46 | Index consistency and integrity |
| `owner-ordered/BookPages.cfg` | 81 | Ordered scans of four possible keys |
| `owner-sequences/ReceiptQueue.cfg` | 2,946 | Receipt expiry, retention, replay and saved replies |
| `owner-turns/Settlement.cfg` | 113 | Authority, rollback, recovery, once-only delivery and conditional progress |
| `reducer-graph/Notices.cfg` | 14 | Monotone notice publication |
| `nested-owner/OwnerChecks.tla` | 74 | Nested owner laws and Rechain state |
| `transaction-expiry/TransactionExpiry.tla` | 190 | Reachable retry and receipt eviction histories |
| Same module, induction step | 1,000 | Candidate states preserve expiry and at-most-once effects |
| `reducer-graph/Bank.tla` | 7 | Rechain replay, conservation and neighboring owner |
| `nested-owner/Nested.tla` | 74 | Nested register transitions |
| `reducer-graph/NoticeRules.tla` | 7 | Publication graph and refused inputs |
| `owner-sequences/SequenceGraph.tla` | 15 | Bounded sequence edits |
| `owner-indexes/StreetRows.tla` | 74 | Record, road and zone consistency |

The last eight checks use the SDK's generated configuration patterns. The last five instantiate the `ReducerGraph` template on staged copies. They check TLA+ graph invariants only. Native comparisons and application tests remain separate.

The modules used solely as supporting libraries here are `ICCall`, `ICRules`, `OwnerIndexes`, `OwnerLaws`, `OwnerOrdered`, `OwnerSequences`, `OwnerTurns`, `ReactorFrame`, `Rechain`, `Recovery`, `TaktRemote` and `VaultOps`. A module's presence in a run does not mean every operator was explored.

`Progress` assumes strong fairness for successful sends, receives and acknowledgments, weak fairness for apply and business reply, and successful cleanup. A blocked task counts as classified. Vault settlement assumes weak fairness for handling and reconciliation. Neither establishes unconditional progress of live ledger transfers.

## Deliberate faults

The runner requires an invariant failure with the specified name and a trace for each control.

| Control | Expected failure | Observed trace |
|---|---|---|
| `reducer-graph/notices/Duplicate.cfg` | `Monotone` | Repeating notice 1 changes the count from 1 to 2 |
| `BlindRetry` | `NoBlindRetry` | An undecodable response permits another attempt after an effect |
| `FreeOnTimeout` | `CallbackAccounting` | A deadline releases a slot while the call is still live |
| `ShipOnAck` | `PaidBeforeShipping` | Shipment occurs while the receiver still has the request queued and zero effects |
| `PayAgain` | `Once` | Two callback handlers apply the same settlement |

For the swap design, these traces motivate a separate payment receipt, a durable unresolved state after a missing reply, and one decision per payment identity. A Reactor acknowledgment alone permits none of the financial transitions.
