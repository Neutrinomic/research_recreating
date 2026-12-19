#!/usr/bin/env bash
# Requires the already reviewed local artifacts. Never build or install packages.
set -euo pipefail
set -o noclobber
cd "$(dirname "$0")"
root="$(cd ../../.. && pwd)"
export CARGO_NET_OFFLINE=true
export RANGESWAP_FIXTURE_POOL_DIR="$root/target/expanded8"
fixture="$root/target/index/catalog-growth-v2-measurement"
release="$root/target/index/catalog-growth-v2/build"

sha256sum --quiet --check inputs.sha256
test "$(realpath node_modules)" = "$(realpath ../../index/test/node_modules)"
printf '%s  %s\n' \
  9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4 "$POCKET_IC_BIN" \
  aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727 "$(command -v cdk-rsx)" \
  8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c "$(command -v node)" \
  2273d262bb67dc4273f8464ddbc4e7b518af9be90d0fab445f0bd4e2320ad9fd "$(command -v wat2wasm)" \
  | sha256sum --quiet --check
python3 -I -B verify.py --inputs
export STORAGE14_FIXTURE=$(sha256sum "$fixture/catalog.wasm" | cut -c1-64)
export STORAGE14_RELEASE=$(sha256sum "$release/catalog.wasm" | cut -c1-64)
mkdir -p target
out=$(mktemp -d "$PWD/target/run.XXXXXXXX")
echo "$out"
export TMPDIR="$out/tmp"
mkdir "$TMPDIR"
cdk-rsx upgrade rehearse --baseline "$fixture/catalog.manifest.json" \
  --candidate "$release/catalog.manifest.json" --scenario capacity.mjs \
  --pocket-ic "$POCKET_IC_BIN" --output "$out/report.json" >"$out/profile.log" 2>&1
python3 -I -B verify.py "$out" >"$out/measured.json"
(cd "$out" && sha256sum report.json profile.log measured.json >checksums)
cat "$out/measured.json"
