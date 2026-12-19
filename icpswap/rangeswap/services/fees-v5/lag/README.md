# J19 automatic conversion when the reference expires

The [V5 fee receiver](../src/lib.rs) checks reference age before funding and again before submitting the swap. With the default controls, **price refusal code 3 can mean the input is still in the receiver or that it is already in the pool**. The first step for an operator is to read the completed command, `status().active` and `balances(route,side)`. Check the original ledger and pool receipts. A planned `sent_amount` alone does not show payment. Leave ambiguous commands open for reconciliation.

## What happened in PocketIC

The [same installed scenario](scenario.mjs) ran on three independent local markets. Each used the exact V5 receiver, C14 pool, V5 registry and two local fixture ledgers from the [pinned inputs](inputs.sha256). The receiver started with 100 input atoms. The input fee was 2 and the output fee was 3. Each run enabled automatic collection and the optional ICP to ICS bridge. The default 1,800-second delay, 86,400-second maximum age, 10% deviation limit and 5% haircut remained in force.

| Sample age at preparation | Decision | Ledger and custody checks |
| --- | --- | --- |
| [2,000 seconds](../target/lag/full-FHEbcCQY/checked/fresh.log) | Converted | After two input transfers and one output transfer, 89 output atoms reached the receiver and 2 input atoms remained in staging. |
| [86,401 seconds](../target/lag/full-FHEbcCQY/checked/expired.log) | Refused before funding | No new ledger rows on either side. All 100 input atoms remained available. |
| [86,270.75 seconds](../target/lag/full-FHEbcCQY/checked/deposited.log) | Refused after deposit | At 86,451.5 seconds the receiver retained 94 in pool credit and 2 in staging. No output moved. After the cycle ended, a separate controller claim withdrew the 94. The receiver got 92 net, staging retained 2 and total input fees were 6. |

All three runs had reference 95 and quote 94 for quoted input 96. The quote cleared the deviation and minimum checks. For the late rejection, the scenario waited for the pending command to end, disabled automation, and submitted a new claim for the existing credit. It checked the original refusal and subsequent claim separately. The test used a pool with no unrelated credit. Review the intended amount and ledger fees before withdrawing from a shared pool balance.

The scenario uses a one-route fixture and explicit clock advances to reach the listed ages. It exercises the real automatic path from claim through the decision, including three 60.25-second gaps in the late case. It does not measure typical network delays or run 385 funded operations. The 250 ms below is a hypothetical delivery lag.

## Why the timing changes

The [older timing calculation](../../../verification/routes14/README.md) assumes exactly one worker turn per minute. The [V5 scheduler](../src/wake.rs) sets a new deadline from the current wake. Late arrivals can therefore accumulate even when no entire minute is missed. The [worker](../src/lib.rs) schedules before waiting for a peer reply. A reply received before the next deadline does not add a separate interval.

Consider a manually configured table with 128 live routes, 127 distinct other inputs, the bridge first and both optional final phases enabled. Assume all claims and conversions progress on the first attempt at each stage. The first claim samples the bridge, and the second side keeps that sample. The [scanner](../src/desk/mod.rs) selects two claims per route. Each successful claim uses two turns, followed by a phase change on the next wake. This takes 512 intervals from the start of the first claim. After a single 1,800-second wait the first conversion starts. The 127 other conversions take seven turns each, followed by one phase change into the bridge. Three more intervals separate bridge preparation from swap submission.

- At zero lag, the preparation age is `60 × (512 + 127 × 7 + 1) + 1,800 = 85,920` seconds. The swap check is at 86,100 seconds. The remaining margin is 300 seconds.
- V5 schedules 1,403 wake deliveries from the first claim through preparation and 1,406 through the swap check, including the single long wait. For each age add accumulated delivery lateness and subtract the initial offset between the first wake and sampling. For the first check also add elapsed time from the bridge wake until price evaluation.
- With zero offsets and 250 ms of lateness at every delivery, preparation is at 86,270.75 seconds and the swap check is at 86,451.5 seconds. At most 213 ms per delivery fits the check under these assumptions. At 214 ms per delivery a stale decision is possible.
- For a table limited to 126 other inputs, the same 250 ms example reaches 86,029.75 seconds. This is the schedule from the prior registry token bound. The 127-input example needs a manually populated table.

Additional polls, suspended callbacks, pauses, manual advances and external timing variation change the result. A swap request accepted by the receiver at the exact age boundary has just one nanosecond before the pool's exclusive cutoff. Keep the existing price and age limits and obtain a fresh reference for a later conversion.

## Local verification

The [timing equations](proof/Lag.smt2) passed six Z3 obligations, three examples and three fault checks. The [TLA+ model](proof/Lag.tla) explored 34 states over six preparation ages, two interstage gaps and fixed successful funding. Four witnesses show early rejection, late rejection, a boundary case and a fresh dispatch. Two deliberate changes bypassed the first or second age check and violated the invariant. The model abstracts the time of the first check and the funding sequence. The installed scenarios separately check custody. These bounded results leave general implementation correspondence and eventual delivery unresolved.

The [initial design run](../target/lag/design/lag.log) could not reach the exact-boundary witness. The finite inputs lacked a preparation age of 86,220 seconds followed by 180 seconds of elapsed time. Adding that case made the witness reachable without changing either price guard.

Inspect the [check plan](proof/verification.toml), [design result](../target/lag/full-FHEbcCQY/design/report.json), [full result](../target/lag/full-FHEbcCQY/checked/report.json), [receipts](evidence.json) and [independent repeat](repeat.json). From this directory use `python3 -IB verify.py` for a read-only replay. Both [runs](../target/lag/full-8q1eu2zk/checked/report.json) passed all eight checks. The verifier checks the three installation identities and rejects 18 altered records per run. For an independent local run, use the same pinned tools and cached dependencies. Keep `node_modules` linked to `../test/node_modules`.

```sh
set -euo pipefail
export CARGO_NET_OFFLINE=true npm_config_offline=true
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
export RANGESWAP_POOL_DIR="$(realpath ../../../target/candidate14)"
export RANGESWAP_REGISTRY_DIR="$(realpath ../../../target/reg14-strict/final/build)"
sha256sum --strict --quiet --check inputs.sha256
out=$(mktemp -d "$PWD/../target/lag/full-XXXXXXXX")
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --offline --tlc-jar "$TLC_JAR" --out-dir "$out/design"
cdk-rsx proof doctor
cdk-rsx proof check --offline --tlc-jar "$TLC_JAR" --pocket-ic "$POCKET_IC_BIN" --out-dir "$out/checked"
python3 -IB verify.py "$out"
```
