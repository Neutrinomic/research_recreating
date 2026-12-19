# RangeSwap

A local reconstruction of the ICPSwap V3 backend in Rust with CDK RSX. Start with the **[interactive report](info/index.html)**. Download the HTML or open it directly from disk to explore the verification map and side-by-side comparison.

**Local test assets only.** Release remains blocked. [Known limits](rangeswap/IMPLEMENTATION.md#release-blockers) include recovery from ambiguous ledger outcomes, history capacity, upgrades, operational controls and independent review. The models have no established correspondence to the installed Wasm.

## Find your way around

| For | Start here |
| --- | --- |
| Product behavior and original service | [Journeys and business rules](SPEC.md) · [API inventory through build 13](PARITY.md) |
| Current implementation | [Service guide](rangeswap/README.md) · [Custody and operations](rangeswap/IMPLEMENTATION.md) · [Arithmetic](rangeswap/ARITHMETIC.md) |
| Local acceptance | [22 scenarios](rangeswap/services/journeys15/README.md) · [Recorded results](rangeswap/services/journeys15/evidence.json) · [Payment replay](rangeswap/services/collector15/replay.html) |
| Formal assurance | [Claim explorer](info/index.html#cmp-formal) · [Proof replay](comparison/icpswap-c15-r2/README.md) · [Score audit](info/index.html#cmp-audit) |
| Comparing a rewrite | [Reusable method](info/RSX-COMPARISON.md) · [Scoring supplement](info/RSX-SCORING.md) · [ICPSwap comparison](comparison/icpswap-c15-r1/README.md) |

## Check a source checkout

Use Python 3.11 or later at the repository root. Inspect the scripts first. These checks use the standard library and local files.

```sh
python3 -IB tools/check_evidence.py
python3 -IB comparison/icpswap-c15-r2/build.py
(cd rangeswap && python3 -IB tools/check_vectors.py)
python3 -IB tools/current.py
```

The [evidence checker](tools/check_evidence.py) validates the recorded acceptance and regression files against their original manifests. Captures from temporary run directories live in [the evidence directory](rangeswap/evidence/journeys15) with each `target` path component renamed `recorded`. The [comparison checker](comparison/icpswap-c15-r2/build.py) reconstructs the report from the published inputs in memory. Neither check starts a simulator.

### Run all four native suites

The current pool is built from the C14 base plus the [C15 changes](rangeswap/services/protocol-claims/overlay). The registry layers [V7](rangeswap/services/protocol-claims/registry) onto V6. The [assembly tool](tools/current.py) verifies the [167 inputs](tools/current.sha256) for those crates, the V5 fee receiver and V2 catalog. Run it with a new output directory. Running Cargo directly under `rangeswap/` tests the earlier pool.

Use [the pinned Rust nightly](rangeswap/rust-toolchain.toml) with `rust-src`, the four locked dependency sets in the Cargo cache and the matching CDK RSX 0.1.5 toolchain. Review [the pool build script](rangeswap/build.rs) before running Cargo. Run these commands in Bash from the repository root.

```sh
set -eu
python3 -IB tools/current.py --out target/current
(
  cd target/current
  export RUSTC="$(rustup which --toolchain nightly-2026-10-15 rustc)"
  export CARGO_TARGET_DIR="$PWD/../native"
  for crate in . services/registry services/fees services/index; do
    rustup run nightly-2026-10-15 cargo test --locked --offline --lib \
      --manifest-path "$crate/Cargo.toml"
  done
)
```

Edit the source layers, then assemble into a new directory with `--development --out target/my-build` for local changes. Keep the reviewed hashes intact until the replacement build has its own evidence. The [history replay test](rangeswap/AUDIT.md) is skipped by default because it needs a private capture.

## Prepared workspace only

The [PocketIC campaign](rangeswap/README.md#recheck-c15-in-the-prepared-workspace) requires sealed Wasm, dependency trees, local tools and older build directories. Some historical records and runners contain absolute paths from that machine. Git excludes these installations, private captures, raw review submissions and repeated simulator output. Preserve the prepared workspace separately before cleaning ignored files. A blanket `git clean -fdx` or `cargo clean` there can break upgrade and replay checks.
