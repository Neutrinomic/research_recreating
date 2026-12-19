# Atomic acknowledgements

The [export lifecycle](../transactions/CONTRACT.md) relies on a complete batch validation before any pending flag is cleared. [Echo.tla](proof/Echo.tla) tests this against a separate set-based rule. It compares the fields of each echoed record to stored slots in the transition. The reference result accepts a batch exactly when the caller and source are current, the count is within the limit and every entry belongs to the visible set. A valid batch removes the intersection of its requested sequence numbers and the pending set. The archived records and a separate financial reservation are constant.

Three records share a request number. Their physical IDs are in reverse order. Two are initially visible. The third can become visible between acknowledgements. The finite model uses a limit of two so that it explores both orders of a mixed batch, empty, sparse, repeated and duplicate requests, and a three-element batch with only two distinct records. It distinguishes a wrong body from a wrong physical ID, sequence or owner request number. A single value represents the rest of the payload. Separate cases vary the origin, generation, current controller and pause state.

The [local report](../../target/echo13-d1/report.json) records 54 distinct states, six reachable witnesses and 15 controls. Each control weakens a comparison or changes an effect. All violated the invariant. The [PocketIC scenario](../../test/transactions/pages.mjs) exercises the installed implementation with actual Wire records, including a changed last record in a full page, 101 entries and controller revocation. The [byte and count limits](../transaction_limits/BOUNDS.md) and [receiver persistence](../../services/transaction-receiver/DESIGN.md) have separate checks.

This proof concerns atomic changes to the pool. A malicious authorized controller could claim persistence without saving anything. The pool retains its complete archive for a replacement receiver. The finite model does not prove that the Wasm implements the rule for arbitrary input sizes.

To repeat locally from this directory, review the [plan](proof/verification.toml) and use a new output directory with the project's pinned CLI and TLC JAR.

```sh
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --offline --tlc-jar "$TLC_JAR" --out-dir target/echo
```
