#!/usr/bin/env bash
# Repeat the 11 pinned local scenarios with the successor manifest.
set -euo pipefail
cd "$(dirname "$0")"
: "${POCKET_IC_BIN:?Use the pinned PocketIC binary}"
export POCKET_IC_LIBRARY_PATH="${POCKET_IC_LIBRARY_PATH:-/run/current-system/sw/lib}"
export CARGO_NET_OFFLINE=true npm_config_offline=true
export RANGESWAP_POOL_DIR="$(realpath -e ../../../target/candidate13)"
export RANGESWAP_REGISTRY_DIR="$(realpath -e ../../../target/reg13-strict/final/build)"
export RANGESWAP_CATALOG_DIR="$(realpath -e ../../../target/index/catalog-growth-v1/build)"
python3 -I -B recheck.py
sha256sum --check --quiet proof/dependencies.sha256
test node_modules -ef ../../fees/test/node_modules
base="$(realpath -e ../../fees-v3/target/exact/build)/fees"
image="$base.manifest.json"
printf '%s  %s\n' \
   aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727 "$(command -v cdk-rsx)" \
   9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4 "$POCKET_IC_BIN" \
   c517354fd04a3d4c0f063b0307700e19cfcee451e052bde1fa95017b49f04dd7 "$image" \
   41c243152ac67b4da1dbc063aac441070b16f8a8b2a59f2c652969d9bc6e2cf7 "$base.wasm" | sha256sum --check
out=$(mktemp -d "$PWD/target/successor.XXXXXXXX")
echo "$out"
export TMPDIR="$out/tmp"
mkdir "$TMPDIR"
for name in rehearse protocol market registry overflow operations operator_reads keep settlement repeat trace; do
  command=(test --artifact "$image")
  case "$name" in
    settlement|repeat) scenario=settlement.mjs ;;
    trace) scenario=trace.mjs ;;
    operator_reads) scenario=../../fees/test/operator.mjs ;;
    keep) command=(upgrade rehearse --baseline "$image" --candidate "$image")
          scenario=../../fees/test/keep.mjs ;;
    *) scenario=../../fees/test/$name.mjs ;;
  esac
  cdk-rsx "${command[@]}" --scenario "$scenario" --output "$out/$name.json" >"$out/$name.log" 2>&1 || {
    cat "$out/$name.log"
    exit 1
  }
  printf 'PASS %s\n' "$name"
done
