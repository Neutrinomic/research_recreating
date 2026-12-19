#!/usr/bin/env bash
# Local PocketIC only. Re-run the eight installed checks on the strict upgrade
# image, then use an actual V1 -> V2 KEEP with Reactor awaiting a receipt.
set -euo pipefail
R=$(cd "$(dirname "$0")" && pwd)
cd "$R/../index"
A=$(realpath ../..)
export RANGESWAP_POOL_DIR="$A/target/candidate14" RANGESWAP_REGISTRY_DIR="$A/target/reg14-strict/final/build"
export RANGESWAP_FIXTURE_POOL_DIR="$A/target/expanded8" CARGO_NET_OFFLINE=true npm_config_offline=true
: "${POCKET_IC_BIN:?set a local PocketIC executable}"
base="$A/target/index/catalog-growth-v1/build/catalog.manifest.json"
image="$A/target/index/catalog-growth-v2/build/catalog.manifest.json"
dir="$R/target/strict"
mkdir "$dir"
check_file() {
  printf '%s  %s\n' "$1" "$2" | sha256sum --quiet -c -
}
check_file 841df0c89a2ebd07b935490b6404dd526c264f68f57ac47d98d39ac44397ea62 "$base"
check_file 86a3a5f4b16750d444f487b5a2d6487b511a6d6d9348423a82bf0d6b478d535a "$image"
check_file 4b2b5ff705fa0ba3660ceb956c756e5a93deb5f836646b4f228883d6b2bd7161 "$(dirname "$image")/catalog.wasm"
check_file ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369 "$RANGESWAP_POOL_DIR/rangeswap.wasm"
check_file be4306c828c30fd7aeef59d6646357be0408ce09dd78074e139d04ffc4abe6bf "$RANGESWAP_REGISTRY_DIR/registry.wasm"
check_file 8adf47d0f09466cf9303fc0f0c08e3e5d8a881cb5dea92f28c3e303cf85f48fb "$RANGESWAP_FIXTURE_POOL_DIR/rangeswap.wasm"
check_file 9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4 "$POCKET_IC_BIN"
cdk-rsx verify "$base" >"$dir/baseline.verify"
cdk-rsx verify "$image" >"$dir/candidate.verify"
installed_check() {
  local name=$1 module=$2
  shift 2
  printf '%s\n' "$name"
  cdk-rsx "$@" --scenario "$module" --pocket-ic "$POCKET_IC_BIN" --output "$dir/$name.json" >"$dir/$name.log" 2>&1
}
installed_check installed test/rehearse.mjs test --artifact "$image"
installed_check registry test/registry.mjs test --artifact "$image"
installed_check retention test/rehearse.mjs upgrade rehearse --baseline "$image" --candidate "$image"
installed_check discovery test/discovery.mjs test --artifact "$image"
installed_check operators test/operators.mjs upgrade rehearse --baseline "$image" --candidate "$image"
installed_check wallet-consent test/consent.mjs test --artifact "$image"
installed_check wallet-keep test/consent-keep.mjs upgrade rehearse --baseline "$image" --candidate "$image"
installed_check reactor ../journeys13/catalog/reactor.mjs upgrade rehearse --baseline "$base" --candidate "$image"
installed_check growth-installed test/growth.mjs test --artifact "$image"
