# Release temporary uploads on a disposable installation

This [J21](../../../SPEC.md#9-operate-the-service) test compares the cost of retaining and clearing the chunk store of a freshly installed pool. The ordinary registry continues to leave the uploads in place. The optional [scenario](scenario.mjs) runs only against the pinned local PocketIC runner. It creates its own registry, two ledger fixtures, unused pool and test identities. It cannot select another target. The operator selects one arm per new instance.

**Leave the store alone unless this single process owns the entire disposable fixture.** Management clears the complete store in one operation. Even a perfect hash comparison cannot detect a writer arriving just after the check. A shared environment, active pool, ambiguous job, external controller, different version or any unaccounted work is outside this test. Never use this as a live maintenance procedure.

## What changes

The [ordinary registry installation](../registry/src/installer.rs) uploads eight parts of at most 512 KiB each for the pinned 3,759,600-byte pool. Each part uses a 1 MiB management slot here. [Independent paired measurements](../../target/idle13-options/README.md) found 8,388,608 bytes of extra memory and 214,312,500 cycles of additional estimated idle burn per day. The test removes these disposable copies before the first creator request. It leaves the approved release, package manifest, version, approved candidate, installed module, application state and creator credit intact.

1. The [fixture](fixture.json) pins the prepared V4 registry and build 13 pool, simulator, registry and pool controllers, target and every ordered chunk hash. The helper also recomputes all eight hashes directly from the pinned Wasm. Review these identities and [dependencies](proof/dependencies.sha256) before using the example.
2. The single process awaits the entire provisioning job. A validation-only stale batch returns conflict on this registry version. A different result, including a dispatch pause, ends the attempt. This read-only business operation incurs a replicated execution, so the subsequent registry version is pinned as well.
3. Two observations must match the [expected values](guard.mjs) in full. These include the approved release and job, controller sets, versions, deployment identity, unused candidate, unconfigured pool, paused state, inventory and entire management store. The ordered release hashes and the unordered store are checked separately. Both simulated and elapsed time must be under five seconds when sending.
4. The attempt is consumed before the first observation. Other attempts cannot run during or after it. Only this process holds the fixture, including through the management reply. After a successful reply it checks for an empty store and the same approved business state. Only then does the creator spend three of eight atoms and activate an empty pool. The baseline uses the same approval, installer and creator journey without the optional operation.
5. On an uncertain result the driver discards the entire fixture. An independent test read checks the actual store for each fault. This observation never triggers activation or a second dispatch.

## Measurements

The [summary](evidence.json) binds all 16 fresh runs to their reports and logs. Three matching samples per arm measure the complete action. The pool and registry cost estimates use cycle differences bracketed by consecutive management probes. They remove one probe debit from each balance. They exclude common setup, activation, host work and external costs. Amounts below are local cycle observations.

| Measurement | Retain | Release after checks |
|---|---:|---:|
| Additional one-time pool cost | 0 | 10,954,000 |
| Additional one-time registry cost | 0 | 12,573,652 |
| Additional combined cost | 0 | 23,527,652 |
| Management bytes retained | 8,388,608 | 0 |
| Estimated pool idle cost per day | 1,983,345,997 | 1,769,033,497 |
| Creator credit after activation, atoms | 5 | 5 |

At the status estimate, the initial cost is recovered after about 2 hours and 38 minutes of otherwise identical storage. For an instance discarded earlier, retaining the chunks can be cheaper. The separate [hourly controls](../../target/idle13-options/measured.json) observed a 9,073,560-cycle saving in the second simulated hour. The corresponding daily estimate is an extrapolation. This comparison says nothing about throughput or live fee schedules. The [trading benchmark](../../evidence/comparison13.html) already starts with a cleared store. Its savings must not be added to this one.

## Assurance and limits

[Window.tla](proof/Window.tla) represents two approved parts, one competing writer, at most one change before dispatch and a lost reply on either side of an effect. The finite IC model has 56 reachable states and 11 witnesses. Fourteen separate controls violate the invariant. For instance, admitting an extra upload after the last inspection invalidates the authorized set immediately. Exclusive access depends on the single driver. This is a process assumption, with no distributed lock or protection against another controller.

Seven [native tests](guard.test.mjs) exercise exact identity, missing fields, same-length substitutions, duplicates, versions, pauses, deadlines, host restrictions and re-entry. [Installed tests](target/checked/report.json) also include a real extra management upload, a changed weight, a newly allocated pool, paused dispatch on both services and an expired review. The unavailable read, request lost before commit and reply lost after commit are injected locally. A second attempt is refused in every arm that requested cleanup. The proof workspace uses custom scenario commands against exact previously prepared images. These are bounded observations. Universal correspondence between model and implementation remains unresolved.

## Repeat locally

Work in this directory. Use the project's pinned CLI 0.1.5, PocketIC 16.1.0, Node.js 24, Python, Java and TLC. Keep `POCKET_IC_BIN` and `TLC_JAR` set to the absolute verified local binaries and set `POCKET_IC_LIBRARY_PATH` when needed. This example depends on the recorded artifacts and existing offline dependencies under `../registry/test` and `../../test`. Review the scripts, [plan](proof/verification.toml) and the [design](DESIGN.md) first. Use fresh output names.

```sh
set -eu
npm ci --offline --ignore-scripts --no-audit --no-fund
sha256sum --check proof/dependencies.sha256
mkdir -p target
export TMPDIR=$(mktemp -d "$PWD/target/tmp.XXXXXXXX")
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --offline --tlc-jar "$TLC_JAR" --out-dir target/design-repeat
cdk-rsx proof doctor
cdk-rsx proof check --offline --tlc-jar "$TLC_JAR" --pocket-ic "$POCKET_IC_BIN" --out-dir target/repeat
node evidence.mjs target/repeat
```

The full plan explicitly exercises the release arm. To compare just one fresh pair after the dependency check, use the same local setup and these two commands. Without the selector, the test retains the store.

```sh
manifest=../../target/reg13-strict/final/build/registry.manifest.json
RSX_DISPOSABLE_CHUNKS=retain cdk-rsx test --artifact "$manifest" --pocket-ic "$POCKET_IC_BIN" --scenario scenario.mjs --output target/retain-sample.json
RSX_DISPOSABLE_CHUNKS=release cdk-rsx test --artifact "$manifest" --pocket-ic "$POCKET_IC_BIN" --scenario scenario.mjs --output target/release-sample.json
```

To recheck the archived run without issuing calls, use `node evidence.mjs target/checked | cmp - evidence.json` after the dependency check.
