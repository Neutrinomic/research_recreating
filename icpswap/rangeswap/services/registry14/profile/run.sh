#!/usr/bin/env bash
# Run only against the reviewed local PocketIC build and existing fixture files.
set -euo pipefail
set -o noclobber
cd "$(dirname "$0")"
root="$(cd ../../.. && pwd)"
export CARGO_NET_OFFLINE=true
export POCKET_IC_MEMORY_ACCESS_TRACE_LIMIT_MIB=1024
export RANGESWAP_POOL_DIR=$root/target/candidate9
export RANGESWAP_POOL_FRESH_DIR=$root/target/candidate10
export RANGESWAP_POOL_SUCCESSOR_DIR=$root/target/upgrade910
export RANGESWAP_C11=$root/target/candidate11
export RANGESWAP_U1011=$root/target/upgrade1011
export RANGESWAP_U911=$root/target/upgrade911
export RANGESWAP_C12=$root/target/candidate12
export RANGESWAP_U1112=$root/target/upgrade1112
export RANGESWAP_U101112=$root/target/upgrade101112
export RANGESWAP_U91112=$root/target/upgrade91112
export RANGESWAP_C13=$root/target/candidate13
export RANGESWAP_U1213=$root/target/upgrade1213
export RANGESWAP_U111213=$root/target/upgrade111213
export RANGESWAP_U10111213=$root/target/upgrade10111213
export RANGESWAP_U9111213=$root/target/upgrade9111213
export RANGESWAP_C14=$root/target/candidate14
export RANGESWAP_U1314=$root/target/upgrade1314
export RANGESWAP_U121314=$root/target/upgrade121314
export RANGESWAP_U11121314=$root/target/upgrade11121314
export RANGESWAP_U1011121314=$root/target/upgrade1011121314
export RANGESWAP_U911121314=$root/target/upgrade911121314

image="$root/target/reg14-strict/final/build/registry.manifest.json"
sha256sum --quiet --check inputs.sha256
test "$(realpath node_modules)" = "$(realpath ../../registry/test/node_modules)"
printf '%s  %s\n' \
  9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4 "$POCKET_IC_BIN" \
  aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727 "$(command -v cdk-rsx)" \
  8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c "$(command -v node)" \
  | sha256sum --quiet --check

mkdir -p target
out=$(mktemp -d "$PWD/target/run.XXXXXXXX")
echo "$out"
export TMPDIR="$out/tmp"
mkdir "$TMPDIR"
local_sample() {
  export ROUTE="$1" WIDTH="$2" TRACE="${4:-0}" PROFILE_OUTPUT="$out/$1-$2-$3"
  echo "$PROFILE_OUTPUT"
  if [[ "$TRACE" != 0 ]]; then
    POCKET_IC_MEMORY_ACCESS_VIEWER_PORT=$(python3 -I -B -c '
import socket
with socket.socket() as s:
    s.bind(("127.0.0.1",0))
    print(s.getsockname()[1])')
    export POCKET_IC_MEMORY_ACCESS_VIEWER_PORT
  else
    unset POCKET_IC_MEMORY_ACCESS_VIEWER_PORT
  fi
  cdk-rsx test --artifact "$image" --scenario scenario.mjs --pocket-ic "$POCKET_IC_BIN" \
    --output "$PROFILE_OUTPUT.json" >"$PROFILE_OUTPUT.log" 2>&1
}

for sample in a b c; do
  for route in direct chain; do
    local_sample "$route" 1 "$sample"
  done
done
for route in direct chain; do
  local_sample "$route" 2 a
done
for route in direct chain; do
  local_sample "$route" 1 single single
  local_sample "$route" 2 pair pair
  local_sample "$route" 2 retry retry
done
sha256sum --quiet --check inputs.sha256
python3 -I -B verify.py "$out" >"$out/measured.json"
cdk-rsx profile view "$out/chain-1-single.trace.json.gz" \
  --baseline "$out/direct-1-single.trace.json.gz" --tab compare --output "$out/compare.html"
(cd "$out" && sha256sum -- *.json *.json.gz *.log compare.html >checksums)
cat "$out/measured.json"
