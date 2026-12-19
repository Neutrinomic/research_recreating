# Creator receipt recovery, J15 and J16

A creator can lose a reply while moving funds into or out of a registry wallet. The [wallet design](../DESIGN.md) keeps the original request in shared storage. On reconnect the owner sees either the original receipt or an unresolved request. Only an authoritative refusal or an invalidated review before submission permits reuse of that request number. A ledger refusal settles an admitted request and consumes its number.

## What the model checks

[CreatorRecovery](CreatorRecovery.tla) checks one `CreatorSafe` invariant at every visited state. These transitions describe the wallet, the registry and its ledger, with separate variables for the durable request, dispatch count, registry row, spendable credit, withdrawal reservation, observed candidates, evidence call, settlement and the user's confirmed result.

| Path | Registry command | Expected effect |
| --- | --- | --- |
| Staged funding | Sweep 14 from the creator's registry staging account | Credit 12 after a fee of 2 |
| Allowance funding | Request 12 from the creator with a fee of 3 | Debit 15 at the ledger and credit 12 in the registry |
| Withdrawal | Request 12 from an available balance of 12 | Reserve all 12 and pay 10 after a fee of 2. A definite ledger refusal restores 12 |
| Return | Spend 3 of 12 on a right, then change the price to 5 | Restore 3 exactly once. Consumption leaves 9 available and prevents a return |

Two prompts can review the same free request ID. The model linearizes their competing inserts, using `log = 1` for the first permit and `log = 2` for its successor. A delayed cleanup for permit 1 cannot erase permit 2, even if the new plan is identical. A closed prompt before sending can clean up its own permit. An interruption without cleanup leaves that entry in place. A malformed registry response or absent receipt keeps the signed intent. The refusal branch represents a decoded, authenticated, empty rejection. The wallet and registry control the original command and evidence dispatch separately.

For one pending ledger movement, the original owner, trusted network, registry, manager ledger, request, ticket, route and terms must all agree. The intent supplies the pre-dispatch terms. The registry row supplies the ticket and timestamp. The combined saved identity represents these observations once a receipt exists. A pre-submit anchor requires an unused request before and after the certified tip read. A pending movement from a legacy session without a local intent can begin at genesis. A verified scan retains any earlier match. A gap or bad proof cannot advance the scan. Empty or multiple matches never offer a call. A new match while the owner is approving invalidates the first choice.

The owner reviews one candidate, including block zero, and must approve the unchanged proposal. The registry checks its own exact stored transfer before applying the receipt. An interrupted evidence response can leave the row pending or already complete. Refreshing after either result sends no payment. Only a matching completed row confirms delivery. Reprocessing an accepted block leaves the original credit or debit unchanged.

## Scope and evidence

The [plan](verification.toml) checks 1,078 distinct states, 38 witnesses and 39 deliberate faults on the RSX IC target. Each `Never…` predicate must be violated after initialization, showing a reachable example. Each mutated control must violate `CreatorSafe`. The [verifier](../models.py) compares checked source files, exact summaries and deterministic portions of the TLC logs.

Each run selects a scenario and one lane. Two candidate positions and one possible later append summarize the scan, with block zero also exercised from genesis. The two positions stand for offsets relative to the beginning of a checked range when a prior anchor exists. The model explores a bounded set of representative schedules. It treats registry refusal classification, atomic journal writes, exact comparison of signed terms, authentic responses and successful certificate verification as abstract predicates. The rights branch abstracts a successful initial issuance and a distinct linked command. Creation, activation and the rest of trading remain in their existing models. This check establishes neither progress under arbitrary failures nor correspondence to all implementations.

Use the local pinned CLI 0.1.5, Java and TLC 1.7.4 from the prepared workspace. From `rangeswap/services/creator/recovery`, choose a fresh local output directory.

```sh
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --offline --out-dir "$PWD/target/fresh-design"
```
