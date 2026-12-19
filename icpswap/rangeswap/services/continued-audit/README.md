# Replay across the 32,768-admission boundary

This disposable PocketIC check exercises [the original continued-admission scenario](../../test/continued.mjs) on the exact candidate9 → upgrade910 KEEP path. It then verifies every chain-0 record, compares the retained prefix to the pre-upgrade certificate, and replays the book from genesis in a temporary Rust test.

## Checks

1. [The scenario](scenario.mjs) calls the shared seed. It fills 32,768 ordinary admissions across 32 owners. The old pool refuses the next ordinary requests. The shared seed closes trading, drains payments and pauses dispatch. At that point the published tip can lag the committed book. The wrapper briefly resumes local maintenance with the market still closed, restores the pause and requires a certified 32,776-record prefix before KEEP.
2. The shared verification checks the old state and uses the original client for the subsequent swap, approval, nine withdrawals and deposit. The wrapper requires 32,780 admissions, 32,818 records and zero pending operations.
3. [The existing verifier](../backup/verify.mjs) checks the source, root key, certificate time, witness and chain tip. It reads all 4,103 pages in reverse order, including the oldest two records. Every original opening, commitment, chain link, index, domain, contract and revision must match. The same chain must pass through the certified prefix at the exact pre-upgrade height. A final certification and metadata read must agree with the first post-upgrade observation.
4. [The launcher](check.py) copies the frozen canonical source from `target/src-upgrade910`, checks each input against the build's recorded inventory, and adds [one test](replay.rs) to the private test module in [the frozen audit reader](../../target/src-upgrade910/src/audit.rs). It verifies each original record forward and calls the existing deterministic `reduce` path. Before applying each of the 12 authentic `Continued` admissions, it increments only the embedded record height in a detached action. The reducer must refuse it with `continued height` at the genuine chain index and retain the prior row count. The genuine record must then apply successfully.
5. The native test checks the prefix hash and count, final hash and count, mode, prices, fee growth, ledger identities, fees and inventory. It verifies all request indexes, settlement flags and receipt links. It compares all 32 live positions and owners' balances, reservations, highest IDs and exit counters. The 45 individually queried operations cover every owner's latest request, all 12 new requests and both original deposits. Each observed status must match the canonical encoded projection including leg states, fees, execution IDs and ledger block numbers.
6. [The evidence checker](attest.py) compares the native input inventory to the immutable upgrade910 build receipt and checks the scenario, supplemental helpers, reports and manifests. The custom proof command rechecks local evidence. It does not create another PocketIC instance.

## Privacy and scope

The exchange uses one mode-0600 file in a temporary private directory under the ignored target tree. The launcher removes it with the temporary Rust copy when the run finishes or a handled check fails. Only success reports, digests, counts and timings are retained. Run on a private host. Forced process termination can interrupt temporary-directory cleanup.

This is a deterministic pool-book replay on one local subnet. It does not replay Takt thunks, resend calls, reconstruct live payment queues or independently certify owner queries or external ledgers. Every record is read from the original pool. The check assumes no archive routing, trusted reviewed code and a trusted local replica and clock. It exercises one migration and one workload. The finite model abstracts authentication and arithmetic. Neither this run nor the model establishes universal equivalence, production capacity or a restoration procedure.

## Reproduce

Review the [plan](proof/verification.toml), [model](proof/ContinuedReplay.tla), scripts and linked dependencies above, [build script](../../target/src-upgrade910/build.rs), [chunk installer](../../test/chunked.mjs), [fixture helpers](../../test/rehearse.mjs), [PocketIC adapter](../upgrades/pocket.mjs), [ledger codec](../../peers/ledger/idl.mjs), and lockfiles. Use the pinned Rust toolchain, CDK RSX 0.1.5, Python 3.11+, Node 24, Java 21, TLA+ 1.7.4 and PocketIC 16.1.0. Set `TLC_JAR` and `POCKET_IC_BIN` to the verified local tools. The test requires the two completed artifacts, the frozen `target/src-upgrade910` source, built fixture ledger, cached Cargo inputs and locked npm dependencies in the pool test, backup and upgrade directories. Install with lifecycle scripts disabled.

From this directory, choose fresh output paths. The launcher prints the evidence directory on its first and last lines.

```sh
set -eu
mkdir -p target
run=$(mktemp -d "$PWD/target/check.XXXXXXXX")
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$run/design"
npm ci --offline --ignore-scripts --no-audit --no-fund
python3 -I -B check.py >"$run/progress.log"
export RANGESWAP_CONTINUED_EVIDENCE=$(sed -n 's/^Completed //p' "$run/progress.log")
python3 -I -B attest.py
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$run/checked"
```
