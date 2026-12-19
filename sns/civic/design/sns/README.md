# Revised Civic design checks

Read [the member journeys](DESIGN.md) and [the individual results](checked-results.txt). The full [CDK RSX report](../../target/civic-custody/snsmodels/report.json) records the TLA+ inputs, deliberate faults and requested examples. All eleven bounded projections were checked together using CLI 0.1.5. The 102 witnesses include successful paths, refusals and recovery. Each of the 85 deliberately faulty configurations produced a trace with a transition. The release includes the completed combined run. A preliminary test injected an error in the starting state for early ballot capacity. That fixture was corrected to break the reservation on a clock tick, so TLC demonstrates a reachable failure after initialization.

## Inspect the saved results

From this directory, use Python 3.11 or later.

```sh
python3 check.py ../../target/civic-custody/snsmodels
```

The checker compares every model input and result digest in the report, demands an exhausted safety search, checks each witness has actual steps and verifies the intended invariant violation in every fault case. Absolute paths in the original logs refer to the prepared environment. The checker uses paths relative to this directory. The report assumes a trusted author and toolchain. It cannot establish that an implementation respects the model.

## Run the finite checks again

Use the project's pinned CLI with Python, Java and the same TLC jar configured via TLC_JAR. Choose a new output directory for each run.

```sh
cdk-rsx proof doctor --design-only
out="target/checked-$(date +%s)"
cdk-rsx proof check --design-only --offline --out-dir "$out"
python3 check.py "$out"
```

The [design](DESIGN.md) covers the proposed local change. No new ledger, payout or voting authority is deployed by these model checks.
