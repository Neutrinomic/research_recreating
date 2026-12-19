#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ -f target/links-env.sh ]]; then source target/links-env.sh; fi
: "${POCKET_IC_BIN:?Use the local PocketIC build}"
dir=design/stale-exit
run=$(mktemp -d "target/expired-proposal-exit.XXXXXXXX")
echo "$run"
artifact=target/journey-run/build/civic.manifest.json
# Run from the output directory so the CLI finds the matching local JS
# packages without introducing a second installation of the dependencies.
cp "$dir/check.mjs" "$run/check.mjs"
ln -s ../../test/node_modules "$run/node_modules"
printf '%s  %s\n' d3cb9aa7f6e1ebfb6bcd119272d5b0d72cbc1250b85d046706f5afdf680a552c target/journey-run/build/civic.wasm | sha256sum --quiet --check -
sha256sum "$dir"/{run.sh,check.mjs} "$run/check.mjs" "$artifact" target/journey-run/build/civic.wasm test/{harness,launch,chunks,ledgers}.mjs test/fixture/load.mjs test/package-lock.json > "$run/inputs.sha256"
cdk-rsx test --artifact "$artifact" --scenario "$run/check.mjs" --output "$run/test.json" > "$run/test.log" 2>&1 || { tail -18 "$run/test.log" | cut -c1-195; exit 1; }
sha256sum --quiet --check "$run/inputs.sha256"
grep 'Delayed finalization verified' "$run/test.log"
sha256sum "$run"/test.{json,log} > "$run/outputs.sha256"
