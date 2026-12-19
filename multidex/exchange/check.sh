#!/usr/bin/env bash
# Fresh, disposable local installations. No external canister endpoints.
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$(dirname "$(rustup which rustc)"):$PATH"
export RUSTC="$(rustup which rustc)" RUSTDOC="$(rustup which rustdoc)"
export POCKET_IC_BIN="${POCKET_IC_BIN:-$(command -v pocket-ic)}"
export TLC_JAR="${TLC_JAR:-$PWD/../multidex/target/tools/tla2tools.jar}"
if [[ -z "${POCKET_IC_LIBRARY_PATH:-}" && -d /run/current-system/sw/lib ]]; then
  export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
fi
m=${1:-artifacts/guard/exchange.manifest.json}
mkdir -p target
out=$(mktemp -d "$PWD/target/rehearsal.XXXXXXXX")
echo "Writing local evidence to $out"
test -r "$m"
node ../ledger-fixtures/pin.mjs >"$out/pin.json"
diff -u ../ledger-fixtures/release.json "$out/pin.json"
cdk-rsx verify "$m" | tee "$out/verify.json"
# The independent design suite can run alongside installation cases.
# No profile measurements run until both complete.
(
  cdk-rsx proof doctor --design-only
  cdk-rsx proof check --design-only --out-dir "$out/design" | tee "$out/design.log"
  python3 verification/summary.py "$out/design" --check | tee "$out/design-summary.log"
) &
design_pid=$!
trap 'wait "$design_pid" || true' EXIT
cdk-rsx takt check-project
cargo test --locked --lib | tee "$out/native.log"
node --test client/*.test.mjs test/recovery-gateway.test.mjs test/pool-gateway.test.mjs test/stage-replace-gateway.test.mjs | tee "$out/amounts.log"
for test in exits deficit rehearse allowance push recovery spot route market; do
  cdk-rsx test --artifact "$m" --scenario "test/$test.mjs" --output "$out/$test.json"
done
cdk-rsx upgrade preflight --baseline "$m" --candidate "$m" | tee "$out/preflight.log"
cdk-rsx upgrade rehearse --baseline artifacts/release/exchange.manifest.json --candidate "$m" \
  --scenario test/bridge.mjs --output "$out/keep-bridge.json"
cdk-rsx upgrade rehearse --baseline "$m" --candidate "$m" \
  --scenario test/bridge.mjs --output "$out/keep-reopen.json"
cdk-rsx upgrade rehearse --baseline "$m" --candidate "$m" --candidate "$m" --candidate "$m" \
  --scenario test/frozen-keep.mjs --output "$out/keep-frozen.json"
cdk-rsx upgrade rehearse --baseline artifacts/current/exchange.manifest.json --candidate "$m" --candidate "$m" \
  --scenario test/keep-maker.mjs --output "$out/keep-maker.json"
for test in rehearse upgrade; do
  cdk-rsx upgrade rehearse --baseline "$m" --candidate "$m" \
    --scenario "test/$test.mjs" --output "$out/keep-$test.json"
done
cdk-rsx upgrade rehearse --baseline "$m" --candidate "$m" \
  --scenario test/upgrade.mjs --expect-rejection 'Takt shutdown requires drained physical and logical work' \
  --output "$out/keep-rejected.json"
node test/desk.mjs --test --artifact "$m" --output "$out/desk.json" 2>&1 | tee "$out/desk.log"
bash src/workflows/settlement/prove.sh "$m" | tee "$out/settlement.log"
wait "$design_pid"
trap - EXIT
echo "Local checks passed in $out"
