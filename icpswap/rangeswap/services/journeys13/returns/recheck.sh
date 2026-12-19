#!/usr/bin/env bash
# Offline PocketIC only. Every run gets a new directory inside this suite.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/../../.."
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
export POCKET_IC_BIN="${POCKET_IC_BIN:-$HOME/.local/bin/pocket-ic}"
export POCKET_IC_LIBRARY_PATH="${POCKET_IC_LIBRARY_PATH:-/run/current-system/sw/lib}"
export RANGESWAP_RECOVERY_OFFICIAL=1 CARGO_NET_OFFLINE=true npm_config_offline=true
test -x "$POCKET_IC_BIN"
test -d test/node_modules/@dfinity/pic
test -d services/registry/test/node_modules/@icp-sdk/core
printf '%s  %s\n' \
  aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727 "$(command -v cdk-rsx)" \
  9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4 "$POCKET_IC_BIN" | sha256sum --check
sha256sum --check --quiet "$here/inputs.sha256"
pool=target/candidate13/rangeswap.manifest.json
registry=target/reg13-strict/final/build/registry.manifest.json
sha256sum --check <<'PINS'
b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711  target/candidate13/rangeswap.wasm
c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4  target/reg13-strict/final/build/registry.wasm
cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b  target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm
PINS
cdk-rsx verify "$pool"
cdk-rsx verify "$registry"
mkdir -p "$here/target"
out=$(mktemp -d "$here/target/run.XXXXXXXX")
echo "Reports in $out"
ln -s "$PWD/test/node_modules" "$out/node_modules"
ln -s "$PWD/test/chunked.mjs" "$out/chunked.mjs"
ln -s "$PWD/test/official" "$out/official"
ln -s "$here/activation.mjs" "$out/rehearse.mjs"
for name in recovery consent-recovery; do
  cp "test/$name.mjs" "$out/$name.mjs"
  cmp "test/$name.mjs" "$out/$name.mjs"
done
printf "export {seed, args} from '../../replacement.mjs'\n" >"$out/replacement.mjs"
run_scenario() {
  cdk-rsx test --artifact "$1" --scenario "$2" --output "$out/$3.json" 2>&1 | tee "$out/$3.log"
}
run_scenario "$pool" "$out/recovery.mjs" recovery
run_scenario "$pool" "$out/consent-recovery.mjs" consent
run_scenario "$pool" test/retirement.mjs retirement
run_scenario "$pool" test/wallet/recovery.scenario.mjs wallet
run_scenario "$registry" "$out/replacement.mjs" replacement
node "$here/review.mjs" "$out" >"$out/evidence.json"
cmp "$here/evidence.json" "$out/evidence.json"
echo "Verified J5 and J22. Evidence matches $here/evidence.json"
