# Detailed admission results

A caller that previously received `1` for both an expired withdrawal and
a stale fee can use `submit_detailed` to distinguish them. Its request has
the same fields and bytes as `submit`. The same relationship holds between
`liquidity_detailed` and `liquidity`. Each method invokes the existing
admission logic exactly once. No additional operation or workflow is created.

For both replies, `code` is the legacy result, `high` is the caller's
highest admitted request ID after the decision, and `now` is the IC time
in nanoseconds. `fee0` and `fee1` are the configured pool fees in token
atoms. A ledger can separately refuse a later transfer if its fee changes.
A client must check the existing operation and its transfer receipts for
settlement. An accepted replay can be pending, completed, or refunded.

| Code | Reason strings |
| --- | --- |
| 0 | `accepted` |
| 1 | `unauthenticated`, `invalid_route`, `invalid_subaccount`, `invalid_amount`, `invalid_request_id`, `unconfigured`, `expired`, `expiry_too_far`, `stale_fee`, `amount_at_or_below_fee`, `invalid_terms` |
| 2–7 | `conflict`, `retired`, `busy`, `insufficient`, `policy`, `slippage`, respectively |
| 8–10 | `not_found`, `math`, `locked`, respectively |
| Unknown | `refused`, with the original code preserved |

When several fields are invalid, the reply gives one reason. An expired
request with a stale fee reports `expired`. A stale fee takes priority over
the amount comparison. Internal direct swaps bypass the transfer fee test.
If a reply goes missing, retry the same request with unchanged fields,
even after expiry. Reusing the ID with new terms can produce a conflict.
A fresh action requires the user's approval of the new terms.

## Scope of verification

From this directory, run `cdk-rsx proof doctor --design-only` then
`cdk-rsx proof check --design-only` with the project's pinned TLC JAR.
The model covers one atomic call to either endpoint, four prior histories
and at most one validation error. It checks the original decision, the
number of new admissions and the caller watermark. Its controls model
rejecting an expired replay, executing a replay twice and hiding distinct
refusals behind the same generic message.

The native tests exercise the complete byte range of result codes and
boundary values. From the project root, use the local build and test ledger
from the project README. The scenario needs the `local-fixtures` feature.

```sh
cdk-rsx test --artifact target/local/rangeswap.manifest.json \
  --scenario test/explain.mjs --output target/explain-report.json
```

The scenario uses both client interfaces against the same pool, compares
request bytes and ICRC-21 previews, replays a funded deposit and a position
mint after expiry, and compares ledger, position, balance and operation
history. These examples do not establish a general refinement proof or
guarantee remote settlement.
