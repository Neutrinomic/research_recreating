#!/usr/bin/env bash
# Requires the already reviewed local artifacts. Never build or install packages.
set -euo pipefail
set -o noclobber
cd "$(dirname "$0")"
root="$(cd ../../.. && pwd)"
export CARGO_NET_OFFLINE=true
export RANGESWAP_FIXTURE_POOL_DIR="$root/target/expanded8"
sha256sum --quiet --check inputs.sha256
test "$(realpath node_modules)" = "$(realpath ../../index/test/node_modules)"
printf '%s  %s\n' \
  9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4 "$POCKET_IC_BIN" \
  aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727 "$(command -v cdk-rsx)" \
  8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c "$(command -v node)" \
  2273d262bb67dc4273f8464ddbc4e7b518af9be90d0fab445f0bd4e2320ad9fd "$(command -v wat2wasm)" \
  | sha256sum --quiet --check
export POCKET_IC_MEMORY_ACCESS_TRACE_LIMIT_MIB=512
mkdir -p target
out=$(mktemp -d "$PWD/target/run.XXXXXXXX")
echo "$out"
export TMPDIR="$out/tmp"
mkdir "$TMPDIR"

catalog_sample() {
  export CATALOG_VERSION="$1" POOLS="$2" TRACE="$3" PROFILE_OUTPUT="$out/$1-$2-$3"
  local image="$root/target/index/catalog-growth-$1/build/catalog.manifest.json"
  echo "$PROFILE_OUTPUT"
  if [[ "$TRACE" = 1 ]]; then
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
for trace in 0 1; do
  catalog_sample v1 64 "$trace"
  catalog_sample v2 64 "$trace"
  catalog_sample v2 128 "$trace"
done
sha256sum --quiet --check inputs.sha256
python3 -I -B verify.py "$out" >"$out/measured.json"
for metric in owner follow ingest pair capacity; do
  cdk-rsx profile view "$out/v2-64-1.$metric.trace.json.gz" \
    --baseline "$out/v1-64-1.$metric.trace.json.gz" --tab compare --output "$out/$metric.html"
done
for metric in latest walk; do
  cdk-rsx profile view "$out/v2-128-1.$metric.trace.json.gz" \
    --baseline "$out/v2-128-1.owner.trace.json.gz" --tab compare --output "$out/$metric.html"
done
(cd "$out" && sha256sum -- *.json *.json.gz *.log *.html >checksums)
cat "$out/measured.json"
