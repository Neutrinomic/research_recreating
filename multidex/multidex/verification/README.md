# SDK verification coverage

These checks exercise examples and mathematical definitions from the CDK RSX CLI 0.1.5 export. The [application results](RESULTS.md) distinguish the much smaller set of rules explicitly composed for MULTI/DEX. Covered here means the positive runs loaded a module or the solver used a definition. It does not imply that every operator or parameter combination ran.

From the app directory, set `TLC_JAR` as described in the [project guide](../README.md) and use fresh output directories.

```sh
python3 verification/check_catalog.py target/catalog --jobs 4
python3 verification/check_sdk_smt.py --out-dir target/induction
```

## Reproduce the review snapshots

After `bash verification/check.sh`, use the printed run directory in place of `RUN`. Run `python3 verification/summary.py RUN --check` to validate the evidence, write three JSON files under `RUN/summary/` and compare them with this directory. The script checks proof input digests, planned claims, witnesses, deliberate faults and the exact settlement obligations. It requires the complete vault and insurance solver inventories and independently reruns the small payoff calculation for comparison. Comparison preserves completed state counts and ignores which valid trace TLC found first and how many states it visited before finding a witness or fault.

For intentional changes, run `python3 verification/summary.py RUN` and review the differences. Copy the three reviewed files into this directory and update [RESULTS.md](RESULTS.md) to match. Neither mode replaces the reviewed snapshots.

## Player and competition checks

The [safety review](../../SAFETY_AND_FAIRNESS.md) explains the proposed rules. The [application results](RESULTS.md) list each model separately. In addition to the CLI plan, the full runner executes settlement, vault, insurance and incentive checks. To rerun the two new calculations alone, choose fresh directories and run these commands from the app root.

~~~sh
python3 proof/insurance/check.py target/new-insurance
python3 proof/incentives/check.py target/new-incentives
~~~

The first writes a standalone Z3 query and reply per obligation. The second enumerates a game with two actions per player under three policies. It writes the payoff matrix, pure equilibria and numerical examples to `summary.json`.

## TLA+ models

The [catalog runner](check_catalog.py) exports the IC target with ICRC, including shared portable models. It checks the CLI version, JAR and reviewed catalog digest, runs every shipped configuration, instantiates the reducer graphs and uses SDK helpers for additional cases. It requires successful positive checks, named witnesses and specific violations for deliberately broken examples. See the [per-case inventory](sdk-tla.json).

| Family | What it covers in the SDK |
|---|---|
| Shared application models | Rechain dispatch and replay, owner isolation, nested records, ordered data, indexes, sequences and recovery |
| IC calls and workflows | Reactor delivery, Takt uncertainty, callbacks, ACK ordering, expiry, retry and delivery induction |
| IC platform | Ingress, query and update context, time, resources, cycles, HTTP, randomness, certification, system tasks and visibility |
| IC management | Provisioning, install, upgrade, snapshots, stable state, image transfer and management operations |
| ICRC | Ledger, delegated spending, retry, paired operations, archived history and checkpoint continuity |

## Solver models

Read the [solver inventory](sdk-smt.json) for the separate Z3 results.

### SDK induction and collection checks

Run `python3 verification/check_sdk_smt.py --out-dir target/sdk-smt` with a fresh output directory, Python 3.11 or later, CDK RSX CLI 0.1.5 and 64-bit Z3 4.15.4. The runner exports the IC kit with ICRC enabled. It writes the input digests and results to `summary.json` and preserves the detailed solver logs. An unexpected answer, a missed control or a changed model inventory fails the run.

All 14 exported SMT-LIB files participated in the checks. Some are shared definitions loaded by another file. Counts below describe the SDK examples.

| Models | Result |
|---|---|
| Escrow, Settlement, IndexedOwner, Custody | Five inductive cases passed. All 21 expected refutations occurred, including wrong recipient, missed recovery, and overpayment. |
| OwnerCollections, Ledger, Ordered, claims | All 30 laws, 16 reachable examples and 25 deliberate errors matched expectations, including price priority and ordering. |
| HistoryLedger, HistoryPoint | Both proofs passed. All ten controls were detected, including a missing legal transfer. |
| OwnerIndex, OwnerIndexContract | All 13 obligations passed, including denial and funding followed by clearing. |
| Window | All three counterexample queries were unsatisfiable, and both the retained-row example and wrong-end control were satisfiable. |
| Notices | All 20 obligations passed, including the append, rejection and second append path. |

These are SDK mathematical checks. Induction covers arbitrary finite histories allowed by each supplied relation. The custody example assumes authenticated replies, monotone tickets and a peer with a fixed fee and a retained receipt. Those assumptions need separate checks for an ICRC integration. These results establish neither liveness nor correspondence with a MULTI/DEX implementation.
