# Optional catalog refresh helper

The [design check](target/design/report.json) passed before implementation. TLC explored **549 distinct states**. It reached all [12 witnesses](target/design/visits.log) and detected 11 deliberate faults. The report SHA-256 is `ff31687fbeba8a33e9a39323a1cfcf0e6d59fd115922c4bb64e285f0ef3e7b7d`.

## Operating contract

* Preview is read-only. Explicit dispatch can call only the generated [refresh and ingest methods](../../services/index/src/lib.rs) for an already enrolled pool. The helper has no task to register, follow, acknowledge exports, transfer assets, modify grants or change controllers.
* Visit approved principals in the supplied fixed order. Charge a visit even if enrollment is missing, a read fails, a projection is clean or an update is rejected. Rotate to the next principal instead of retrying the same write in that visit. A retired pool can still need projection maintenance. An empty list or a zero budget needs no dispatch.
* Consider ownership and public fills independently. A visit can request **one page of at most eight rows for each**, with zero calls for clean projections. An unknown refresh outcome is not permission to repeat it. Independently eligible feed work can proceed after fresh checks. On a subsequent turn, observe the actual projections again.
* Use a trusted host and generated bindings for the intended catalog, pool and signing principal. Before each dispatch require the current enrolled identity, including pool ID, ordered ledger pair, registry, tier and creation. Require current authority and the same grant revision observed for this visit. A missing or mismatched observation cannot authorize a dispatch.
* An accepted write can advance one page without completing the scan. Use a matching post-write observation to distinguish progress from completion. Unknown outcomes, refusals and unavailable readbacks are not completion evidence. Revisit the source later.

The [operator contract](../../services/index/OPERATIONS.md) and [permit implementation](../../services/index/src/operators.rs) bind authority at the catalog. A revoke and re-add observed between operations blocks the stale grant even when the principal is again authorized. The next visit obtains a current observation. **The client cannot detect every change after its last observation.** The current methods take pool and limit without a client-supplied policy revision. If revoke and re-add both occur before destination execution, the destination may accept a newly valid grant. The catalog checks authority at execution and rechecks its captured permit after asynchronous work. This design makes no stronger atomicity claim.

## Model and boundaries

[Sync.tla](proof/Sync.tla) chooses among 19 initial cases. Its three representative principals appear in the unsorted order 7, 2, 9. Two full rounds visit each twice. The first can be missing or stuck, the second has multiple pages, and the third is retired. A [busy-pool trace](target/design/visits/NeverFinish.log) reaches progress on visit two and completion on visit five despite an earlier unknown result. The [stale-grant trace](target/design/visits/NeverBlocked.log) observes revisions 1, 2 and 3 and suppresses ingest under the old permit. A [fresh turn](target/design/visits/NeverFresh.log) captures revision 3.

The [RSX plan](proof/verification.toml) injects failures in rotation, turn accounting, enrollment, preview mode, identity matching, revision matching, clean suppression, allowed methods, retry handling, page size and readback. Each must violate `FairVisit`. The two independent method gates model authenticated observations and their decisions. Policy revisions are external events. The helper never edits policy. The model does not infer a live release hash or select arbitrary methods from a peer response.

This is a finite design check. It assumes a fixed unique pool list, trusted observations, bounded host waits and scheduling of subsequent turns. The invariant checks ordering and budgets on every explored prefix. It does not force the host to run, bound a remote reply, prove eventual catch-up, verify binding authenticity, or certify an implementation. Readback classifications are abstract outcomes. Use separate installed tests for real cursors, feed counts and callback behavior.

## Rerun

Run locally from the repository root with cdk-rsx-cli 0.1.5, Java 21 and TLC 1.7.4. The CLI chooses a fresh output directory by default.

```sh
cd rangeswap/verification/catalog_sync
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
printf '%s  %s\n' 936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88 "$TLC_JAR" | sha256sum --check
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --offline
```

Only the reviewed model, witnesses and fault configurations run. No catalog, pool, ledger or upstream service is launched.
