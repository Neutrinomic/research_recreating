# V5 registry upgrade cost on local PocketIC

For the final registry confirmation, the five-upgrade path used **2.96% more cycles** than the direct path after subtracting the status check. Submitting a duplicate concurrently cost much more. Both copies conflicted, then one serial retry succeeded. The two measured intervals together used 137,821,994 cycles on the direct path and 141,495,658 cycles on the longer path. That sum excludes the intervening checks. Serialize confirmations for a given pool and read back the current revision and digest after a conflict.

The [local report](target/run.oCIf2qLC/measured.json) covers 14 fresh fixtures. The [RSX Profiler comparison](target/run.oCIf2qLC/compare.html) shows both single successes. Six complete traces cover single, pair and retry on each path. The verifier reconciled each trace with ordinary balance observations and found no registry heap or stable memory growth.

| Final confirmation | Raw cycles | Adjusted cycles | Instructions | Executions | Ordinary samples, ms |
| --- | ---: | ---: | ---: | ---: | --- |
| Direct, single success | 48,451,686 | 46,885,686 | 8,529,843 | 5 | 22.9, 26.6, 26.2 |
| Direct, two conflicts | 92,065,118 | 90,499,118 | 15,423,559 | 10 | 32.1 |
| Direct, serial retry | 48,888,876 | 47,322,876 | 8,748,438 | 5 | 23.8 |
| Fifth, single success | 49,841,732 | 48,275,732 | 9,055,866 | 5 | 82.4, 29.5, 30.5 |
| Fifth, two conflicts | 94,787,016 | 93,221,016 | 16,446,508 | 10 | 44.4 |
| Fifth, serial retry | 49,840,642 | 48,274,642 | 9,055,321 | 5 | 63.1 |

Compared with the previous V4 measurements using the raw cycle convention, the direct case increased by 160 cycles and 80 instructions. The longest case increased by 197,138 cycles and 56,069 instructions. V4 ended at the fourth upgrade and V5 at the fifth. The timing samples are from this shared local host. No latency percentile or capacity target is inferred.

## Scope and controls

The [scenario](scenario.mjs) starts a new V5 registry and two local ICRC fixtures for each sample. It uses the [reviewed upgrade fixture](../test/rotation14.mjs) to provision and fund one registered pool, complete the preceding upgrades and stage the last KEEP. The direct case upgrades fresh 13 to 14 with one position. The longer case starts at 9 with 64 positions and upgrades through 10, 11, 12, 13 and 14. Both use a single LP. History depth and position count vary together.

Each timed interval covers only the final 80-byte `record_pool_upgrade` request or pair from submission to decoded replies. Pool installation, the other canisters' costs, prior registrations, status probes, replay checks, continuity checks and exits are outside the adjusted result.

Each trace uses its own fixture because this PocketIC version appends prior captures when tracing restarts. The retry fixture still executes the pair first. The harness stops tracing before reading the final balance. Two adjacent `canister_status` readings before the call measure the 1,566,000-cycle probe debit. Subtracting that debit reconciles the registry balance difference with the trace's execution, ingress, request transmission and response transmission totals, including refunds. Raw debits retain one probe for comparison with the [V4 report](../../../REGISTRY13.md#local-cost-of-recording-the-pin).

For each pair the harness submits both copies before collecting either reply. Both returned conflict code 2 in this scheduling run. The old digest and revision remained unchanged and the target profile was unavailable. Only then did one serial retry succeed. Replaying the old request with either the original or updated revision returned conflict. The revision advanced once. This test does not authorize retries after uncertain delivery.

Outside each measurement, the fixture compares prior receipts with the new owner activity view, verifies balances, checks two prior history observations and three new governance observations, and replays a mint. Retirement then permits the original LP to exit once. Both ledgers and the prior client confirm settlement.

These local observations are descriptive. They cannot establish production latency, throughput, IC billing, absolute installation cost, V4-to-V5 registry migration behavior or all possible duplicate schedules. This fixture starts with a fresh V5 registry and upgrades the pool only.

## Reproduce locally

Use this prepared workspace with the existing V5 and pool manifests, generated clients, fixture ledger, Node dependencies, RSX CLI and local PocketIC profiler. Inspect [the runner](run.sh), [test](scenario.mjs), [verifier](verify.py), imports and [input digests](inputs.sha256) before executing. The runner sets the 21 artifact paths, verifies pinned inputs and binaries, uses only local PocketIC and generates a new output directory. The profiler control interface uses loopback with redirects disabled. No package installation or deployment is needed.

```bash
cd rangeswap/services/registry14/profile
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
sha256sum --quiet --check inputs.sha256
bash run.sh
```

To recheck the archived run in the same directory, use the commands below. The verifier checks all local PASS receipts, scenario and artifact digests, raw and adjusted cycle figures, complete instruction traces, typed outcomes and unchanged registry memory sizes. Checksums cover the report, original captures and standalone RSX Profiler comparison. These hashes detect changes to the saved files and carry no external attestation.

```bash
set -euo pipefail
out=target/run.oCIf2qLC
sha256sum --quiet --check inputs.sha256
(cd "$out" && sha256sum --quiet --check checksums)
python3 -I -B verify.py "$out" | cmp - "$out/measured.json"
```
