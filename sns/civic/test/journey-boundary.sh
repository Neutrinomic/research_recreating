#!/usr/bin/env bash
# Run in Civic after the usual local test setup. A synthetic-stake image
# with a controller batch method belongs only on a fresh local PocketIC.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${POCKET_IC_BIN:?Use the local PocketIC server}"
mkdir -p target/mandate-study
run=$(mktemp -d "$PWD/target/mandate-study/run.XXXXXXXX")
printf 'Private boundary rehearsal in %s\n' "$run"
mkdir "$run/source"
export CARGO_TARGET_DIR="$PWD/target/mandate-study/cache"
sha256sum test/{journey-boundary.sh,journey-boundary.mjs,harness.mjs,chunks.mjs,ledgers.mjs,launch.mjs,fixture/load.mjs,cert/history.mjs,package-lock.json} > "$run/harness.sha256"
cp -R Cargo.toml Cargo.lock rust-toolchain.toml build.rs src "$run/source/"
(
  cd "$run/source"
  find Cargo.toml Cargo.lock rust-toolchain.toml build.rs src -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > "$run/inputs.sha256"
  # Every follow edit still goes through the live Council, admission and
  # recorded reducer. The batch shares one Store scope and one IC message.
  cat > "$run/driver.rs" <<'DRIVER'

#[cfg(feature = "load-test")]
#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn probe_batch(first: u64, count: u32) -> Result<u64, String> {
    live()?;
    if !(1..=8_192).contains(&count) {
        return Err("invalid batch size".into());
    }
    let at = now();
    let owner = select(|d| neuron_of(d, 1).unwrap().owner);
    root::with(|app| {
        let start = app.history().stats(1)?.unwrap().next_index;
        if first != start {
            return Ok(Err("stale index".into()));
        }
        let end = first + u64::from(count);
        for index in first..end {
            let action = Command::Member(Change::Edit {
                owner, edit: Edit::Follow(if index % 2 == 1 { 2 } else { 0 }), at,
            });
            assert_eq!(app.council().dispatch(app.audit(), &action)?, Ok(index));
        }
        assert_eq!(app.history().stats(1)?.unwrap().next_index, end);
        Ok(Ok(end))
    })
}
DRIVER
  cat "$run/driver.rs" >> src/council/membership.rs
  cdk-rsx build --offline --locked --features load-test --out-dir "$run/build" 2>&1 | tee "$run/build.log"
  cdk-rsx verify "$run/build/civic.manifest.json" | tee "$run/verify.json"
)
CIVIC_BOUNDARY_RESULTS="$run/results.json" cdk-rsx test --artifact "$run/build/civic.manifest.json" \
    --scenario test/journey-boundary.mjs --output "$run/installed.json" 2>&1 | tee "$run/installed.log"
sha256sum --quiet -c "$run/inputs.sha256" "$run/harness.sha256"
printf 'Boundary receipts in %s\n' "$run"
