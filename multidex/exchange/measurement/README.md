# Exchange workload on local PocketIC

Use a prepared exchange manifest, Node 24, the installed pinned test dependencies,
`didc`, and the RSX Profiler build of PocketIC 16.1.0. Follow
[the ledger fixture setup](../test/ICRC.md) first. From the exchange directory
run the following command. The first argument is the manifest path relative to
the exchange directory, or an absolute path.

```sh
POCKET_IC_BIN="$(command -v pocket-ic)" ./measurement/run.sh artifacts/direct/exchange.manifest.json
```

The runner writes a fresh directory inside `target/`. Each installation has its
own SDK receipt in `test.json` and workload observations in `load.json`. A run
fails on any unexpected code, malformed reply, missing response, settlement
timeout, accounting mismatch, unbalanced fill receipts, queue overrun, or
unexpected spot call in the profiled samples. It also checks that the inputs
are unchanged across the matrix. Use the resulting `summary.json` for aggregate
measurements and `crossing.html` to compare the first and eighth waves.

## Workload

* Fresh exchange, five local ICRC ledgers. Every buyer deposits 5,000 test
  ckUSDC. Every seller deposits one test ckBTC. Principal fixtures, side rotation
  and request keys are fixed in the scenario. PocketIC decides execution order.
* Three unprofiled runs per population (2 and 12 principals) and maximum
  outstanding request count (1 and 6). Eight waves each submit six asks and
  six bids at 25,000 ckUSDC per ckBTC for 0.001 ckBTC each. Each side drains
  before the opposite side starts. No artificial clock advancement is used.
* Spot time starts before the first order and ends at the last decoded reply.
  Per-item latency starts at encoding and ends on decoding. A burst queues
  messages before ticking, then collects all outstanding replies. Throughput
  divides verified completions by elapsed time pooled over the three runs.
  Latency percentiles use nearest ranks on pooled samples. Block checks, wallet
  reads, and reserve audits happen outside this interval.
* Check each owner's balances, maker/taker fees and per-fill receipts against
  the expected native amounts. Maker sequence at a tied price must follow
  **committed** order IDs. No assumption is made about ingress fairness.
  Check all five reserves and unchanged ledger block counts.
* Outside the timed stream, race six intents with one key and different prices,
  drain 30 makers with one order, cancel the winner and audit 128 closed tickets.
  Fill all 128 resting slots with new asks, then check six capacity refusals and
  replay an archived order. Cancel one ask and resubmit a refused key. Verify
  that a cancellation through order 256 leaves the new order 257 held. Cancel
  it and reconcile all five ledgers again. Withdraw
  100 test ckUSDC, replay the completed withdrawal and require exactly one
  matching ICRC-3 receipt, the expected fee, released lock and exact reserve.
* Payment latency starts at `execute_transfer` after preparation and any
  approval. It includes polling through the first confirmed status. Payment
  sample counts differ by population. Cycle deltas are exchange balance
  changes only. They exclude ledger and client balances.

## Longer run on a single installation

The `12-6-sustained` trial uses one additional unprofiled installation. It runs
96 waves for 1,152 orders and 576 fills without resetting the exchange or
changing the simulated clock. The report keeps this trial in `sustained` and
excludes it from the four short-run cells. Check every order by its original
owner and key, match all private fills to both parties and walk the public
tape in six pages pinned to the first response. The first page carries
market aggregates. Subsequent reads fetch trades only. Check an early order
retry and changed terms, audit all five ledgers and pay out once. This trial
tests repeated compaction with six outstanding messages at a time. It does
not measure uninterrupted admission when 128 live orders remain resting.

## Profile boundaries

Two additional traced installations use width one. The profiler adapter
relies on the pinned pic-js client interface. It reads only the server started
by the SDK. It requires the installed Wasm hash, complete execution accounting,
zero dropped executions and instructions, and reconciled instruction charges.
The compact report records diagnostic, stack and origin truncation flags in
that order. Use execution totals when stack or origin details are incomplete.
Payment profiles include callback and timer turns. Read the status queries
separately. Counts of `call_perform` describe the exchange's own sends.
A global timer dispatch can include a self-call.

The separate host capture `contention.icprofile` covers the six conflicting
orders. The host profile is a process-tree observation including local harness
overhead. These short windows are unsuitable for extrapolating CPU capacity.
Neither traced installation contributes to ordinary timing. Local results
cannot establish mainnet latency, sustained capacity, network fairness, or
safety beyond the bounded scenarios. The finite journal still limits the
number of recorded actions on an installation.
