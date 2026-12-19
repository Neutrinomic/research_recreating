#!/usr/bin/env bash
# Keep the release tree unchanged while the SDK resolves scenario dependencies.
set -euo pipefail
cd "$(dirname "$0")/../exchange"
export POCKET_IC_BIN="${POCKET_IC_BIN:-$(command -v pocket-ic)}"
if [[ -z "${POCKET_IC_LIBRARY_PATH:-}" && -d /run/current-system/sw/lib ]]; then
    export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
fi
export CHROMIUM_PATH="${CHROMIUM_PATH:-$(command -v chromium)}"
test -x "$CHROMIUM_PATH" || { echo "Set CHROMIUM_PATH to a Chromium executable." >&2; exit 1; }
mkdir -p target
out=$(mktemp -d "$PWD/target/paths.XXXXXXXX")
mkdir "$out/verification" "$out/exchange" "$out/operations"
cp ../operations/fuel{,.test}.mjs "$out/operations/"
node --test --test-reporter=tap "$out/operations/fuel.test.mjs" | tee "$out/fuel.tap"
manifest=${1:-artifacts/guard/exchange.manifest.json}
tasks=(paths pressure pull-recovery proceeds audit-race swap-expiry maker-journey execution conservation fee-change shortfall treasury deadline-race exit-race cancel-reply cancel-open market-view account-pages account-view scale-orders scale-swaps rollover exit-at-limit late-order profile-api profile-view profile-cost direct-swaps direct-view direct-cost direct-partial direct-edge paired-swaps paired-view paired-cost paired-edges enter-overlap departure-view price-quorum price-breaker price-cost price-epochs price-view
       stage-clock stage-exits stage-priority stage-view stage-cost stage-races stage-overlap stage-drain
       limit-trade limit-priority limit-view limit-capacity handle-trade handle-capacity handle-view
       stall-trade stall-race stall-browser stall-capacity stall-sweep credit-slice maker-restart
       admission-order admission-browser admission-cost admission-exit pool-trade pool-browser pool-missing pool-cost replace-trade replace-browser replace-cost stage-replace-trade stage-replace-browser stage-replace-exit stage-replace-sell stage-replace-capacity guard-orders guard-trade guard-browser)
# paired-edges imports the route fixture for its funded starting balances.
cp ../verification/route-trap.mjs "$out/verification/"
for task in "${tasks[@]}"; do
  cp "../verification/$task.mjs" "$out/verification/"
done
ln -s "$PWD/test" "$out/exchange/test"
ln -s "$PWD/test/node_modules" "$out/node_modules"
# Every scenario starts its own simulator. The default runs one at a
# time. Parallel workers write disjoint reports and join before KEEP.
workers=${LOCAL_PATH_JOBS:-1}
[[ "$workers" =~ ^[1-8]$ ]] || { echo "LOCAL_PATH_JOBS must be 1 through 8" >&2; exit 2; }
export manifest out
(
  for task in "${tasks[@]}"; do
    case "$task" in *-capacity|*-cost) printf '%s\n' "$task";; esac
  done
  for task in "${tasks[@]}"; do
    case "$task" in *-capacity|*-cost) continue;; esac
    printf '%s\n' "$task"
  done
) | xargs -P "$workers" -n 1 bash -c '
  task=$1
  if cdk-rsx test --artifact "$manifest" --scenario "$out/verification/$task.mjs" \
      --output "$out/$task.json" >"$out/$task.log" 2>&1; then
    tail -1 "$out/$task.log"
  else
    echo "Failed $task" >&2
    tail -30 "$out/$task.log" >&2
    exit 1
  fi
' local-scenario
for task in keep-capacity keep-mixed keep-intent keep-fills; do
  cp "../verification/$task.mjs" "$out/verification/"
  cdk-rsx upgrade rehearse --baseline "$manifest" --candidate "$manifest" \
    --scenario "$out/verification/$task.mjs" --output "$out/$task.json"
done
cp ../verification/keep-account.mjs "$out/verification/"
cdk-rsx upgrade rehearse --baseline artifacts/operations/exchange.manifest.json --candidate "$manifest" \
  --scenario "$out/verification/keep-account.mjs" --output "$out/keep-account.json"
cp ../verification/keep-rollover.mjs "$out/verification/"
cdk-rsx upgrade rehearse --baseline artifacts/markets/exchange.manifest.json --candidate "$manifest" --candidate "$manifest" \
  --scenario "$out/verification/keep-rollover.mjs" --output "$out/keep-rollover.json"
cp ../verification/keep-profile.mjs "$out/verification/"
cdk-rsx upgrade rehearse --baseline artifacts/rollover/exchange.manifest.json --candidate "$manifest" --candidate "$manifest" \
  --scenario "$out/verification/keep-profile.mjs" --output "$out/keep-profile.json"
cp ../verification/keep-direct.mjs "$out/verification/"
cdk-rsx upgrade rehearse --baseline artifacts/accounts/exchange.manifest.json --candidate "$manifest" --candidate "$manifest" \
  --scenario "$out/verification/keep-direct.mjs" --output "$out/keep-direct.json"
cp ../verification/keep-paired.mjs "$out/verification/"
cdk-rsx upgrade rehearse --baseline artifacts/direct/exchange.manifest.json --candidate "$manifest" --candidate "$manifest" \
  --scenario "$out/verification/keep-paired.mjs" --output "$out/keep-paired.json"
cp ../verification/keep-marks.mjs "$out/verification/"
cdk-rsx upgrade rehearse --baseline artifacts/paired/exchange.manifest.json --candidate "$manifest" --candidate "$manifest" \
  --scenario "$out/verification/keep-marks.mjs" --output "$out/keep-marks.json"
cp ../verification/keep-stages.mjs "$out/verification/"
cdk-rsx upgrade rehearse --baseline artifacts/marks/exchange.manifest.json --candidate "$manifest" --candidate "$manifest" \
  --scenario "$out/verification/keep-stages.mjs" --output "$out/keep-stages.json"
cp ../verification/keep-limits.mjs "$out/verification/"
cdk-rsx upgrade rehearse --baseline artifacts/stages/exchange.manifest.json --candidate "$manifest" --candidate "$manifest" \
  --scenario "$out/verification/keep-limits.mjs" --output "$out/keep-limits.json"
cp ../verification/keep-handles.mjs "$out/verification/"
cdk-rsx upgrade rehearse --baseline artifacts/limits/exchange.manifest.json --candidate "$manifest" --candidate "$manifest" \
  --scenario "$out/verification/keep-handles.mjs" --output "$out/keep-handles.json"
cp ../verification/keep-stall.mjs "$out/verification/"
cdk-rsx upgrade rehearse --baseline artifacts/handles/exchange.manifest.json --candidate "$manifest" --candidate "$manifest" \
  --scenario "$out/verification/keep-stall.mjs" --output "$out/keep-stall.json"
cp ../verification/keep-closure.mjs "$out/verification/"
cdk-rsx upgrade rehearse --baseline artifacts/stall/exchange.manifest.json --candidate "$manifest" --candidate "$manifest" \
  --scenario "$out/verification/keep-closure.mjs" --output "$out/keep-closure.json"
cp ../verification/keep-pools.mjs "$out/verification/"
cdk-rsx upgrade rehearse --baseline artifacts/closure/exchange.manifest.json --candidate "$manifest" --candidate "$manifest" \
  --scenario "$out/verification/keep-pools.mjs" --output "$out/keep-pools.json"
cp ../verification/keep-replacements.mjs "$out/verification/"
cdk-rsx upgrade rehearse --baseline artifacts/pools/exchange.manifest.json --candidate "$manifest" --candidate "$manifest" \
  --scenario "$out/verification/keep-replacements.mjs" --output "$out/keep-replacements.json"
cp ../verification/keep-stage-replace.mjs "$out/verification/"
cdk-rsx upgrade rehearse --baseline artifacts/replacements/exchange.manifest.json --candidate "$manifest" --candidate "$manifest" \
  --scenario "$out/verification/keep-stage-replace.mjs" --output "$out/keep-stage-replace.json"
cp ../verification/keep-guard.mjs "$out/verification/"
cdk-rsx upgrade rehearse --baseline artifacts/staged-replace/exchange.manifest.json --candidate "$manifest" --candidate "$manifest" \
  --scenario "$out/verification/keep-guard.mjs" --output "$out/keep-guard.json"
printf 'Additional checks passed in %s\n' "$out"
