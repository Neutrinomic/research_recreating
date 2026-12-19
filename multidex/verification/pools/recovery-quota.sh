#!/usr/bin/env bash
# Supplemental local IC exercise for the pool closure quota.
set -euo pipefail
cd "$(dirname "$0")/../../exchange"
export POCKET_IC_BIN="${POCKET_IC_BIN:-$(command -v pocket-ic)}"
if [[ -z "${POCKET_IC_LIBRARY_PATH:-}" && -d /run/current-system/sw/lib ]]; then
    export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
fi
manifest=${1:-artifacts/replacements/exchange.manifest.json}
out=$(mktemp -d "$PWD/target/quota.XXXXXXXX")
echo "Local quota evidence in $out"
mkdir -p "$out/verification/pools" "$out/exchange"
cp ../verification/pools/recovery-quota.mjs "$out/verification/pools/"
ln -s "$PWD/test" "$out/exchange/test"
ln -s "$PWD/test/node_modules" "$out/node_modules"
cdk-rsx test --artifact "$manifest" --scenario "$out/verification/pools/recovery-quota.mjs" \
    --output "$out/quota.json" 2>&1 | tee "$out/quota.log"
