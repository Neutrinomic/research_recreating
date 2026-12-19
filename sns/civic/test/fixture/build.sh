#!/usr/bin/env bash
# Build the same package at the same path for both sides of KEEP.
set -euo pipefail
cd "$(dirname "$0")"
out="$(cd ../.. && pwd)/target/fixture"
mkdir -p "$out"
# Archive each source snapshot before changing the disposable working copy.
work="$(mktemp -d "$out/source.XXXXXXXX")"
trap 'rm -rf "$work"' EXIT
cp -R Cargo.toml Cargo.lock rust-toolchain.toml src "$work/"
marker="$PWD/marker.rs"
scenario="$PWD/test/rehearse.mjs"
cd "$work"
baseline="$out/baseline/fixture.manifest.json"
candidate="$out/candidate/fixture.manifest.json"
cdk-rsx build --locked --archive-sources --out-dir "$out/baseline"
cdk-rsx verify "$baseline"
cat "$marker" >>src/lib.rs
cdk-rsx build --locked --archive-sources --out-dir "$out/candidate" --upgrade-from "$baseline"
cdk-rsx verify "$candidate"
cdk-rsx upgrade preflight --baseline "$baseline" --candidate "$candidate"
if [[ -n "${POCKET_IC_BIN:-}" ]]; then
    cdk-rsx upgrade rehearse --baseline "$baseline" --candidate "$candidate" \
        --scenario "$scenario" --output "$out/rehearsal-${work##*.}.json"
fi
