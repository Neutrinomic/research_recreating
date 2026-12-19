#!/usr/bin/env bash
# Test only the two immutable local builds on a private PocketIC instance.
set -euo pipefail
cd "$(dirname "$0")/../../exchange"
export POCKET_IC_BIN="${POCKET_IC_BIN:-$(command -v pocket-ic)}"
if [[ -z "${POCKET_IC_LIBRARY_PATH:-}" && -d /run/current-system/sw/lib ]]; then
  export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
fi
before=artifacts/closure/exchange.manifest.json
after=artifacts/pools/exchange.manifest.json
out=$(mktemp -d "$PWD/target/replacement.XXXXXXXX")
echo "Replacement rehearsal in $out"
mkdir -p "$out/verification/replacement" "$out/exchange"
ln -s "$PWD/test" "$out/exchange/test"
ln -s "$PWD/test/node_modules" "$out/node_modules"
cp ../verification/replacement/keep.mjs "$out/verification/replacement/"
cdk-rsx upgrade rehearse --baseline "$before" --candidate "$after" --candidate "$after" \
  --scenario "$out/verification/replacement/keep.mjs" --output "$out/keep.json" 2>&1 | tee "$out/keep.log"
python3 -B ../verification/replacement/check.py "$out/keep.json"
