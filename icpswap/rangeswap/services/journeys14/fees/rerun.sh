#!/usr/bin/env bash
# Explicitly local replay, always in a new directory. No build, download or deployment.
set -euo pipefail
cd "$(dirname "$0")"
app=$(cd ../../.. && pwd -P)
export CARGO_NET_OFFLINE=true npm_config_offline=true
export POCKET_IC_BIN="${POCKET_IC_BIN:-$HOME/.local/bin/pocket-ic}"
export POCKET_IC_LIBRARY_PATH="${POCKET_IC_LIBRARY_PATH:-/run/current-system/sw/lib}"
export RANGESWAP_POOL_DIR="$app/target/candidate14"
export RANGESWAP_REGISTRY_DIR="$app/target/reg14-strict/final/build"
export RANGESWAP_CATALOG_DIR="$app/target/index/catalog-growth-v1/build"
cli=$(command -v cdk-rsx)
node=$(command -v node)
printf '%s  %s\n' \
  aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727 "$cli" \
  9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4 "$POCKET_IC_BIN" \
  8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c "$node" | sha256sum --check
python3 -I -B verify.py --inputs
suite=../../fees-v4/test
v4=../../fees-v4/target/exact/build/fees.manifest.json
v3=../../fees-v3/target/exact/build/fees.manifest.json
if [[ ! -e node_modules ]]; then ln -s "$suite/node_modules" node_modules; fi
[[ node_modules -ef "$suite/node_modules" ]]
mkdir -p target
out=$(mktemp -d "$PWD/target/replay.XXXXXXXX")
export TMPDIR="$out/tmp"
mkdir "$TMPDIR"
printf 'Local receipts in %s\n' "$out"

run_case() {
  local name=$1
  shift
  if ! "$cli" "$@" --pocket-ic "$POCKET_IC_BIN" --output "$out/$name.json" >"$out/$name.log" 2>&1; then
    tail -n 25 "$out/$name.log" >&2
    return 1
  fi
  printf 'Passed %s\n' "$name"
}
for name in settlement registry market operations trace rehearse protocol operator overflow capacity repeat; do
  run_case "$name" test --artifact "$v4" --scenario "$suite/${name/repeat/settlement}.mjs"
done
for name in race fresh128; do
  run_case "$name" test --artifact "$v4" --scenario "$name.mjs"
done
for name in large ring; do
  run_case "$name" upgrade rehearse --baseline "$v3" --candidate "$v4" --scenario "$name.mjs"
done
run_case upgrade_payment upgrade rehearse --baseline "$v3" --candidate "$v4" --scenario "$suite/keep.mjs"
run_case retained upgrade rehearse --baseline "$v4" --candidate "$v4" --scenario "$suite/keep.mjs"
run_case reject upgrade rehearse --baseline "$v4" --candidate "$v3" --scenario "$suite/reject.mjs" \
  --expect-rejection 'root catalog rejected'
python3 -I -B verify.py --run "$out" >"$out/summary"
printf 'Verified %s/summary\n' "$out"
