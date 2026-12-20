# Civic DAO

Civic is a local Internet Computer DAO built with CDK RSX 0.1.5. Members can participate in a simulated ICP sale, stake CIV, delegate votes, submit proposals, withdraw unlocked stake and redeem rewards. Governance can approve treasury grants and hash-pinned upgrades of registered apps.

**Use local test assets only.** The V12 evidence covers individual runs. The full V12 qualification is incomplete, and a legacy V5 withdrawal stayed held through a refused upgrade. Civic supports a subset of SNS proposal actions.

Read [SNS vs Civic on voting safety](https://rsx-sdk.com/articles/sns-civic-governance/) to see how both systems handled a second vote and which voting rules Civic checked against a mathematical model.

The [comparison method](info/RSX-COMPARISON.md) describes the scoring rules. The comparison separates formal evidence for two voting rules from the original three-reviewer grades. Run `python3 scripts/check-comparison.py` to recheck the published scores offline. Verifying the raw measurements also requires the local archive.

## Try it locally

Use Bash, Node.js 24 or newer with npm, Python 3.11 or newer, rustup, curl, GNU coreutils and the CDK RSX profiling build of PocketIC. The local verification used PocketIC 16.1.0. Use the CLI matching [Cargo.lock](civic/Cargo.lock). Run from the repository root.

```sh
rustup toolchain install stable --profile minimal
rustup toolchain install nightly-2026-10-15 --profile minimal --component rust-src
rustup run stable cargo install --locked cdk-rsx-cli --version 0.1.5
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
bash scripts/prepare-local.sh
bash civic-assurance/play.sh members
```

Set `POCKET_IC_BIN` to your actual local executable. If the server requires a separate library search path, set `POCKET_IC_LIBRARY_PATH`. The first setup installs dependencies, fetches two hash-pinned ledger images if absent, builds the managed app fixture and prepares the ordinary Civic canister. Each [demo mode](civic-assurance/README.md) runs on a disposable local instance. Type `quit` to finish.

## Run checks

```sh
bash scripts/check-local.sh
bash scripts/check-local.sh --installed
```

The first command runs launcher checks, SNS inventory controls, JavaScript tests and the Rust library suite. The second includes those checks and exercises protected grant recipients, splits and withdrawals, maturity and payment recovery on installed Wasm. Keep the environment from setup. Neither command qualifies a release.

- [Business rules and architecture](civic/DESIGN.md) describe the Store reducers, Rechain history and Takt workflows.
- [Member examples](civic/examples/README.md) and [journey coverage](civic/JOURNEYS.md) explain permissions and expected outcomes.
- [Application instructions](civic/README.md), [proof plan](civic/proof/verification.toml) and [verification boundaries](civic/CHECKS.md) cover model checks and the full qualification process. The full plan also needs the archived predecessor artifacts.
- [SNS scope](civic/SNS.md) describes policy and feature differences.

## Keep builds and evidence separate

Git contains source, pinned SDK skills, lockfiles, proof inputs, the original client compatibility fixture, the [licensed index fixture](civic/test/fixture/README.md), local checks and the portable report. Large run directories, machine-specific receipts and private reviewer working files stay outside Git. A clone alone cannot reproduce historical audit receipts. The links into `target/` in older design notes refer to local runs and require their original output directories.

Use a separate output directory for each release. The setup command reuses and verifies an existing `civic/target/local/build`. If verification fails or sources change, preserve the old bundle and build a fresh one. Pass its manifest explicitly to the launcher. Keep the original application, toolchain and Cargo paths for a supported upgrade. RSX can assign a different compiler identity after a checkout moves. Always run upgrade preflight and a populated rehearsal for the specific pair.

After stopping builds, run `python3 scripts/clean-cache.py` to preview disposable compiler profiles. Add `--apply` to remove them. Avoid blanket cleanup of `civic/target` or ignored files. Local verification may depend on archived build manifests, receipts, tools and migration fixtures stored there.
