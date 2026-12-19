#!/usr/bin/env bash
# A profiling binary can create synthetic stake. Never install it for a sale.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${POCKET_IC_BIN:?Use the profiling-enabled PocketIC executable}"
export POCKET_IC_INSTRUCTION_PROFILE_MAX_ORIGIN_RANGES=3145728
export POCKET_IC_MEMORY_ACCESS_TRACE_LIMIT_MIB=1024
mkdir -p target
run=$(mktemp -d "$PWD/target/measure.XXXXXXXX")
export CIVIC_PROFILE_DIR="$run"
echo "Local evidence in $run"
cdk-rsx build --locked --features load-test --debug-artifacts --out-dir "$run/build"
manifest="$run/build/civic.manifest.json"
cdk-rsx verify "$manifest"
cdk-rsx test --artifact "$manifest" --scenario test/measure.mjs --output "$run/test.json"
# The raw origin tables exceed the offline viewer's expanded input limit.
# Resolve both with the exact installed image first. The comparison retains
# the per-execution totals, while raw traces stay alongside the summaries.
for size in 1000 10000
do
    cdk-rsx profile symbolize --artifact "$manifest" --trace "$run/$size-trace.json.gz" --output "$run/$size-source.json"
done
cdk-rsx profile view "$run/10000-source.json" --baseline "$run/1000-source.json" --tab compare --output "$run/comparison.html"
cdk-rsx test --artifact "$manifest" --scenario test/capacity.mjs --output "$run/capacity.json"
for case_name in density retention
do
    cdk-rsx test --artifact "$manifest" --scenario "test/$case_name.mjs" --output "$run/$case_name.json"
done
