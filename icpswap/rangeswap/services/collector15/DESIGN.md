# Maintenance with an allocated receiver

The [receiver policy](../protocol-claims/target/exact/source/src/book/policy.rs) creates a pool account on successful binding. [LP transfers](../protocol-claims/overlay/src/book/lp.rs) can also create a recipient account. The [earlier V6 observer](../upgrade14/renewed/target/client/observe.mjs) equated account coverage with distinct callers, and [capacity checks](../upgrade14/renewed/room.mjs) assumed at most one owner per admission. Both could stop a registered upgrade before the first withdrawal. This client correction implements the existing [J12, J19 and J21 rules](../../../SPEC.md). It makes no protocol, task, permission or on-chain state change.

## What must remain observable

1. Reconstruct the distinct set of assigned accounts from the complete transaction archive, open withdrawals, the nonanonymous bound receiver and the recorded beneficiaries of position transfers. Preserve evidence of old recipients even if a delegate moves the position on again. Match the user count, current position owners, both balances and all three activity lanes for every principal. The creator and observers can have no account. An empty response by itself proves no allocation.
2. Keep the two capacity questions separate. The high request number must match ordinary history. A bound account with no requests still has room when the owner table is full. An unassigned bystander cannot use that same room.
3. Approve the exact C14 and C15 manifests, pool, creation, V7 registry and current management observations under the original controller pair. Compare the receiver's own identity, code, authority, policy, route and command state while the pool is running and stopped. Require dispatch held at the receiver during maintenance. Retain the snapshot on any detected drift.
4. Before registration compare both pool clients against the approved custody, and compare the C15 public history with the C14 collection events and gross credits. Refuse a partial prefix for this short-history rehearsal. Verify the complete certified action chains independently with [the offline reducer](../protocol-claims/history.py).
5. Reopen in the prior mode. Only the V5 canister sends its own pool withdrawals. Distinguish available credit, a reserved gross amount, an actual ICRC payment and a V5 log of the payment. Check fees and treasury balances on both sides. A scheduled or forced repeat with no new income must not move any tokens.
6. Refuse an equally sized participant list that replaces the position beneficiary with an observer. After reopening, the former holder cannot close it. The new holder can submit their first request through the C14 client. A retry through the C15 client must reproduce both original ledger blocks without a second debit.

## Local assumptions

Registration and maintenance use the single-writer PocketIC host and test approval store described in the [operator guide](../upgrade14/README.md). Local queries can inspect private owner state for comparison. No wallet key or production approval infrastructure is supplied. The receiver uses its two configured base tokens and one registry route. A fresh fee schedule is a fixture assumption. Claims here do not cover the separate conversion and governance transfer workflows.

The [bounded model](proof/Collector.tla) checks allocation and one side at a time. Installed tests must also combine both assets, compare journal and ledger receipts, check an already paid but unbooked command and keep an unspendable fee-sized credit available for a later round.
