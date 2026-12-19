#!/usr/bin/env bash
# Reviewed local artifacts only. Place the selected scenario over the pool test path read-only.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
ROOT=$PWD
APP=$(realpath ../../rangeswap)
A=/tmp/icpswap-research.gI7CAjfA/relative.wasm
B=$APP/services/protocol-claims/target/exact/fresh
PIC=$HOME/.local/bin/pocket-ic
CLI=$HOME/.cargo/bin/cdk-rsx
WRAP=/nix/store/1hdv13fdl67zzkjaydylpmnlxvfmcgf2-bubblewrap-0.12.0/bin/bwrap
printf '%s  %s\n' c61e9f04a352c0fe355ed6a0c0892733acb10c0fe0bbe0400fc1c98276f09440 "$A" 6d3620112ed531fc989da15485dfb9a84f9c99f88033e274dd0659f5c011e069 "$B/rangeswap.wasm" 9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4 "$PIC" cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b "$APP/target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm" | sha256sum --quiet -c -
for job in "$@"; do
  case $job in
    pilot*) scenario=active; count=4 ;;
    pair*) scenario=active; count=32 ;;
    idle*) scenario=idle; count=32 ;;
    *) exit 2 ;;
  esac
  [[ $job =~ ^[a-z]+[0-9]+$ ]]
  dir="$ROOT/raw/$job"
  mkdir "$dir"
  echo "$job $(date -u +%T)"
  env -i HOME=/tmp LANG=C.UTF-8 PATH=/run/current-system/sw/bin CARGO_NET_OFFLINE=true npm_config_offline=true ICPSWAP_POOL_WASM=/tmp/relative.wasm POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib POCKET_IC_BIN="$PIC" COMPARISON_TRADES="$count" \
  "$WRAP" --unshare-net --die-with-parent --ro-bind / / --dev /dev --proc /proc --tmpfs /tmp --ro-bind "$A" /tmp/relative.wasm --bind "$dir" "$dir" --ro-bind "$ROOT/bench/$scenario.mjs" "$APP/test/compare.mjs" --chdir "$APP" -- \
   "$CLI" test --artifact "$B/rangeswap.manifest.json" --scenario "$APP/test/compare.mjs" --pocket-ic "$PIC" --output "$dir/report.json" >"$dir/result.log" 2>&1 || { tail -15 "$dir/result.log"; exit 1; }
  tail -1 "$dir/result.log"
done
