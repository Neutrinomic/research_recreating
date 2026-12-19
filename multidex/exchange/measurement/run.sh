#!/usr/bin/env bash
# Each cdk-rsx test launches its own offline, fresh PocketIC instance.
set -euo pipefail
cd "$(dirname "$0")/.."
manifest=${1:-artifacts/guard/exchange.manifest.json}
: "${POCKET_IC_BIN:=$(command -v pocket-ic)}"
export POCKET_IC_BIN
mkdir -p target
out=$(mktemp -d "$PWD/target/exchange-load-XXXXXX")
printf 'Saving evidence in %s\n' "$out"
sha256sum "$manifest" test/{load.mjs,ledgers.mjs,chunked.mjs,package-lock.json} measurement/{profile.mjs,report.mjs,run.sh} >"$out/inputs.sha256"
cdk-rsx --version >"$out/versions"
"$POCKET_IC_BIN" --version >>"$out/versions"
"$POCKET_IC_BIN" explain >"$out/rules.json"
"$POCKET_IC_BIN" explain --rule ic.memory.heap.access.v1 >"$out/heap-rule.json"
"$POCKET_IC_BIN" profile explain >"$out/system-rules.json"

measure() {
  local dir="$out/$1-$2-$3" traced=0 sustained=0
  if [[ "$3" == profile ]]; then traced=1; fi
  if [[ "$3" == sustained ]]; then sustained=1; fi
  mkdir "$dir"
  MDX_OUTPUT="$dir" MDX_SEATS="$1" MDX_WIDTH="$2" MDX_PROFILE="$traced" MDX_SUSTAINED="$sustained" \
    cdk-rsx test --artifact "$manifest" --scenario test/load.mjs --output "$dir/test.json"
}

# Alternate launch order. Keep tracing out of the three latency trials.
for trial in 1 2 3; do
  if [[ "$trial" == 2 ]]; then
    measure 12 6 "$trial"; measure 12 1 "$trial"
    measure 2 6 "$trial"; measure 2 1 "$trial"
  else
    measure 2 1 "$trial"; measure 2 6 "$trial"
    measure 12 1 "$trial"; measure 12 6 "$trial"
  fi
done
measure 12 6 sustained
measure 2 1 profile
measure 12 1 profile
sha256sum --check "$out/inputs.sha256"
node measurement/report.mjs "$out"
cdk-rsx profile view "$out/12-1-profile/late-cross.json.gz" --tab compare \
  --baseline "$out/12-1-profile/early-cross.json.gz" --output "$out/crossing.html"
