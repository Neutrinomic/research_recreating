#!/usr/bin/env bash
# Rehearse on local PocketIC. Preserve the frozen reports and prepared artifacts.
set -euo pipefail
cd "$(dirname "$0")"
sha256sum --quiet --check SHA256SUMS
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic" POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
python3 -I -B installed/verify.py | cmp - installed/evidence.json
python3 -I -B ledgers/verify.py
cd ../..
export CARGO_NET_OFFLINE=true npm_config_offline=true
root=$PWD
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
for n in 1314 121314 11121314 1011121314 911121314; do export "RANGESWAP_U$n=$root/target/upgrade$n"; done
t=$root/services/registry14/test
base=$root/target/reg13-strict/final/build/registry.manifest.json
image=$root/target/reg14-strict/final/build/registry.manifest.json
out=$(mktemp -d "$t/../target/rehearse.XXXXXXXX")
out=$(realpath "$out")
printf 'Local output %s\n' "$out"
run_case() {
  local scenario="$1" kind="$2" name
  name=$(basename "$scenario" .mjs)
  test ! -e "$out/$name.json"
  local -a args
  if [[ "$kind" = keep ]]; then
    args=(upgrade rehearse --baseline "$base" --candidate "$image")
  else
    args=(test --artifact "$image")
  fi
  cdk-rsx "${args[@]}" --scenario "$scenario" --pocket-ic "$POCKET_IC_BIN" --output "$out/$name.json" >"$out/$name.log" 2>&1 || { tail -n 25 "$out/$name.log"; return 1; }
  tail -n 1 "$out/$name.log"
}

for path in direct single linked series chain; do
  run_case "$t/rotation14-$path.mjs" keep
  run_case "$t/rotation14-local-$path.mjs" fresh
done
for path in fresh drift skipped; do
  run_case "$t/rotation14-$path.mjs" fresh
done
run_case "$root/services/registry/test/exit-keep.mjs" keep
run_case "$root/services/registry/test/exit-race.mjs" fresh
for name in "$out"/*.json; do
  cmp "$name" "$root/target/reg14-strict/final/installed/$(basename "$name")"
done
python3 -I -B "$t/../owner/prepare.py"
run_case "$root/target/registered14v5/owner/history.mjs" fresh
cmp "$out/history.json" "$t/../owner/target/primary.json"
echo "The 16 repeated reports match the archived runs."
