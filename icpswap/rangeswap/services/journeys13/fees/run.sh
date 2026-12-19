#!/usr/bin/env bash
# Run only against the pinned local Wasm files and local PocketIC executable.
set -euo pipefail
cd "$(dirname "$0")"
: "${TLC_JAR:?Use the local TLC 1.7.4 jar}"
: "${POCKET_IC_BIN:?Use the installed local PocketIC binary}"
: "${POCKET_IC_LIBRARY_PATH:=/run/current-system/sw/lib}"
export POCKET_IC_LIBRARY_PATH CARGO_NET_OFFLINE=true npm_config_offline=true
export RANGESWAP_POOL_DIR="$(realpath ../../../target/candidate13)"
export RANGESWAP_REGISTRY_DIR="$(realpath ../../../target/reg13-strict/final/build)"
export RANGESWAP_CATALOG_DIR="$(realpath ../../../target/index/catalog-growth-v1/build)"
export TMPDIR="$PWD/target/tmp"
mkdir -p "$TMPDIR"
sha256sum --check --quiet proof/dependencies.sha256
printf '%s  %s\n' \
   aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727 "$(command -v cdk-rsx)" \
   936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88 "$TLC_JAR" \
   9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4 "$POCKET_IC_BIN" | sha256sum --check
test -d ../../fees/test/node_modules/@dfinity/pic
if [[ ! -e node_modules ]]; then ln -s ../../fees/test/node_modules node_modules; fi
test node_modules -ef ../../fees/test/node_modules
run=$(mktemp -d "$PWD/target/run.XXXXXXXX")
printf 'Working in %s\n' "$run"
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --offline --tlc-jar "$TLC_JAR" --out-dir "$run/design"
cdk-rsx proof doctor
cdk-rsx proof check --offline --tlc-jar "$TLC_JAR" --pocket-ic "$POCKET_IC_BIN" --out-dir "$run/checked"
python3 -I -B recheck.py --run "$run"
