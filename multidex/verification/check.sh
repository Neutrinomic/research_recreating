#!/usr/bin/env bash
# Verify one set of local results. This does not authorize public deployment.
set -euo pipefail
cd "$(dirname "$0")/.."
publish=()
if [[ ${1:-} == --publish ]]; then
  publish=(--publish)
  shift
fi
if (( $# < 5 || $# > 6 )); then
  echo 'Usage: verification/check.sh [--publish] CORE_RUN IC_RUN REHEARSAL LOAD_RUN_OR_--measure ADDITIONAL_RUN [PROBE_RUN]' >&2
  exit 2
fi
python3 multidex/verification/summary.py "$1" --check
python3 exchange/verification/summary.py "$2" --check
mkdir -p exchange/target
work=$(mktemp -d "$PWD/exchange/target/verified.XXXXXXXX")
python3 verification/route/check.py "$work/route" --check
python3 -B verification/direct/math/check.py "$work/direct-math" --check
python3 -B verification/netminimum/math/check.py "$work/netminimum-math" --check
python3 -B verification/sizing/math/check.py "$work/sizing-math" --check
python3 -B verification/prices/math/check.py "$work/prices-math" --check
python3 -B verification/release.py --check-marks-baseline >"$work/marks-baseline.json"
python3 -B verification/release.py --check-stages-baseline >"$work/stages-baseline.json"
python3 -B verification/release.py --check-limits-baseline >"$work/limits-baseline.json"
python3 -B verification/release.py --check-handles-baseline >"$work/handles-baseline.json"
python3 -B verification/release.py --check-stall-baseline >"$work/stall-baseline.json"
python3 -B verification/release.py --check-closure-baseline >"$work/closure-baseline.json"
python3 -B verification/release.py --check-pools-baseline >"$work/pools-baseline.json"
python3 -B verification/release.py --check-replacements-baseline >"$work/replacements-baseline.json"
python3 -B verification/stagedreplace/test_baseline.py
python3 -B verification/release.py --check-staged-baseline >"$work/staged-baseline.json"
python3 -B verification/guard/test_baseline.py
bash verification/guard/activation/rehearse.sh
bash verification/priceadmission/model/rehearse.sh
python3 -B verification/guard/bands.py --check >"$work/bands.json"
python3 -B verification/priceadmission/model/native_units.py
# Each design exercise owns its model, generated TLC logs and RSX report.
# Wait for every exit status before accepting any of the design evidence.
design_pids=()
for suite in stagedreplace/model stagedreplace/exit stagedreplace/phase replacementic poolclosure poolfunding; do
  bash "verification/$suite/rehearse.sh" >"$work/${suite//\//-}-design.log" 2>&1 &
  design_pids+=("$!")
done
failed=0
for pid in "${design_pids[@]}"; do wait "$pid" || failed=1; done
if (( failed )); then
  tail -n 10 "$work"/*-design.log >&2
  exit 1
fi
python3 -B verification/replacement/check.py
python3 -B verification/replacementwake/check.py --check
python3 -B verification/fundingreference/replay.py --check >"$work/bridge-baseline.json"
python3 -B verification/timeoutpolicy/rounding.py >"$work/rounding.json"
python3 -B verification/sellbounds/check.py --check >"$work/sell-bounds.json"
python3 -B verification/timeoutpolicy/bounds.py --check >"$work/stall-bounds.json"
python3 -B verification/shieldreference/replay.py --check >"$work/shields.log"
python3 -B verification/timeoutpolicy/motoko.py --check >"$work/stall-motoko.json"
python3 -B verification/marks/compare.py "$work/prices-math"
python3 -B verification/guard/rollback.py --check results/guard-rollback.json
python3 -B verification/guard/price_rollback.py --check results/guard-price-traps.json
python3 -B verification/guard/stage_rollback.py --check results/guard-stage-traps.json
python3 -B verification/guard/decision_rollback.py --check results/guard-decision-traps.json
python3 -B verification/guard/cancel_rollback.py --check results/guard-cancel-traps.json
python3 -B verification/guard/timeout_rollback.py --check results/guard-timeout-traps.json
python3 -B verification/guard/seal_rollback.py --check results/guard-seal-traps.json
python3 -B verification/guard/pool_rollback.py --check results/guard-pool-traps.json
python3 -B verification/guard/replace_rollback.py --check results/guard-replace-traps.json
python3 -B verification/guard/restage_rollback.py --check results/guard-restage-traps.json
python3 -B verification/guard/guarded_rollback.py --check results/guard-guarded-traps.json
python3 -B verification/guard/rule.py --check results/guard-rule.json
# Design suites use independent inputs and fresh directories. Join every
# process before starting the isolated workload, even after a failure.
pids=()
for suite in freeze maker session tabs fuel cancel history market atomic rollover late profile direct netminimum sizing prices breaker pricewindow anchorclock staging stagerest orderhandles timeoutpolicy stallpolicy makerprotection admission auxiliary; do
  runner="verification/$suite/check.py"
  if [[ "$suite" == auxiliary ]]; then runner=verification/auxiliary.py; fi
  python3 "$runner" "$work/$suite" --check &
  pids+=("$!")
done
failed=0
for pid in "${pids[@]}"; do wait "$pid" || failed=1; done
if (( failed )); then exit 1; fi
# The temporal search can exhaust the TLC time budget under concurrent load.
# Give it a dedicated turn with the same model, controls and time limit.
python3 verification/disconnect/check.py "$work/disconnect" --check
python3 -B verification/accessibility/check.py --check
python3 coverage/check.py
python3 -m unittest discover -s coverage -p 'test_*.py'
manifest=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["manifest"])' "$3/verify.json")
POCKET_IC_BIN="${POCKET_IC_BIN:-$(command -v pocket-ic)}" node verification/stages/desk.mjs --artifact "$manifest" | tee "$work/staged-desk.log"
POCKET_IC_BIN="${POCKET_IC_BIN:-$(command -v pocket-ic)}" node verification/stall/desk.mjs --artifact "$manifest" | tee "$work/stall-desk.log"
POCKET_IC_BIN="${POCKET_IC_BIN:-$(command -v pocket-ic)}" node verification/guard/desk.mjs --artifact "$manifest" | tee "$work/guard-desk.log"
POCKET_IC_BIN="${POCKET_IC_BIN:-$(command -v pocket-ic)}" node verification/guard/immediate.mjs --artifact "$manifest" --output "$work/guard-immediate.json" | tee "$work/guard-immediate.log"
probe=${6:-}
if [[ -z "$probe" ]]; then
  python3 verification/route/probe.py "$manifest" | tee "$work/probe.log"
  probe=$(sed -n 's/^Local rollback fixture in //p' "$work/probe.log")
fi
test -s "$probe/route-trap.json"
profile=$4
if [[ "$profile" == --measure ]]; then
  test -s "$3/design-summary.log"
  grep -q 'Bounded settlement check complete' "$3/settlement.log"
  test -s "$5/keep-capacity.json"
  test -s "$5/profile-api.json"
  test -s "$5/profile-view.json"
  test -s "$5/profile-cost.json"
  test -s "$5/keep-profile.json"
  test -s "$5/direct-swaps.json"
  test -s "$5/direct-view.json"
  test -s "$5/direct-cost.json"
  test -s "$5/direct-partial.json"
  test -s "$5/direct-edge.json"
  test -s "$5/keep-direct.json"
  test -s "$5/paired-swaps.json"
  test -s "$5/paired-view.json"
  test -s "$5/paired-cost.json"
  test -s "$5/paired-edges.json"
  test -s "$5/enter-overlap.json"
  test -s "$5/departure-view.json"
  test -s "$5/keep-paired.json"
  for task in price-quorum price-breaker price-cost price-epochs price-view keep-marks; do
    test -s "$5/$task.json"
  done
  for task in stage-clock stage-exits stage-priority stage-view stage-cost stage-races stage-overlap stage-drain keep-stages limit-trade limit-priority limit-view limit-capacity keep-limits handle-trade handle-capacity handle-view keep-handles stall-trade stall-race stall-browser stall-capacity stall-sweep keep-stall credit-slice maker-restart admission-order admission-cost admission-exit admission-browser keep-closure pool-trade pool-browser pool-missing pool-cost keep-pools replace-trade replace-browser replace-cost keep-replacements stage-replace-trade stage-replace-browser stage-replace-exit stage-replace-sell stage-replace-capacity keep-stage-replace guard-orders guard-trade guard-browser keep-guard; do
    test -s "$5/$task.json"
  done
  bash exchange/measurement/run.sh "$manifest" | tee "$work/load.log"
  profile=$(sed -n 's/^Saving evidence in //p' "$work/load.log")
  test -f "$profile/summary.json"
fi
# release.py also checks the candidate's own design run at REHEARSAL/design
# and runs staging/holds.py against that candidate's arithmetic and journal limits.
# Publish a complete result only after every recorded check succeeds.
python3 verification/release.py "$3" "$profile" "$5" "${publish[@]}" --probe "$probe" --snapshot "$work/current-sources.tar.gz" >"$work/pending.json"
mv "$work/pending.json" "$work/local-release.json"
printf 'Local evidence verified at %s/local-release.json\n' "$work"
echo 'Public release remains blocked. The strict parity check is separate.'
