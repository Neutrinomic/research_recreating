#!/usr/bin/env bash
# Pass the load-test manifest built by profile.sh with --debug-artifacts.
# The seeding endpoint and CIV mint fixture belong on disposable PocketIC.
set -euo pipefail
if (( $# != 1 )); then
  echo 'Usage: bash test/sns-scale.sh LOAD_TEST_BUILD/civic.manifest.json' >&2
  exit 2
fi
manifest=$(realpath "$1")
build=$(dirname "$manifest")
cd "$(dirname "$0")/.."
if [[ -f target/links-env.sh ]]; then source target/links-env.sh; fi
: "${POCKET_IC_BIN:?Use the profiling-enabled PocketIC executable}"
export POCKET_IC_INSTRUCTION_PROFILE_MAX_ORIGIN_RANGES=3145728
export POCKET_IC_MEMORY_ACCESS_TRACE_LIMIT_MIB=1024
run=$(mktemp -d "$PWD/target/sns-scale.XXXXXXXX")
export CIVIC_SNS_SCALE_DIR="$run"
echo "Local voting reward measurements in $run"
python3 - "$manifest" <<'PY'
import json, sys
from pathlib import Path
build = json.loads(Path(sys.argv[1]).read_bytes())
if build['features'] != ['load-test'] or not build['sourceUnchangedDuringBuild']:
    sys.exit('Requires a stable build of the load-test feature only')
PY
sha256sum "$manifest" "$build"/civic.{wasm,origin.json,wire.json,wire.ts,wire.runtime.mjs,wire.codec.mjs} \
    "$(command -v cdk-rsx)" "$POCKET_IC_BIN" target/ledgers/{ledger-canister,ic-icrc1-ledger}.wasm.gz \
    test/{sns-scale.sh,sns-scale.mjs,harness.mjs,ledgers.mjs,chunks.mjs,launch.mjs,fixture/load.mjs,package-lock.json,trace-reader.mjs,fixture/ic-icrc1-index-ng.wasm.gz} \
    > "$run/inputs.sha256"
{ cdk-rsx --version; node --version; "$POCKET_IC_BIN" --version; uname -smr; } > "$run/runtime.txt"
cdk-rsx verify "$manifest" > "$run/verified.txt"
for count in 1000 10000; do
  CIVIC_SNS_COUNT="$count" cdk-rsx test --artifact "$manifest" --scenario test/sns-scale.mjs \
    --output "$run/$count.json" 2>&1 | tee "$run/$count.log"
  cdk-rsx profile symbolize --artifact "$manifest" --trace "$run/$count-trace.json.gz" \
    --output "$run/$count-source.json"
done
cdk-rsx profile view "$run/10000-source.json" --baseline "$run/1000-source.json" \
  --tab compare --output "$run/comparison.html"
sha256sum --quiet --check "$run/inputs.sha256"
(
  cd "$run"
  sha256sum ./{1000,10000}{.json,.log,-summary.json,-trace.json.gz,-source.json} \
      comparison.html runtime.txt verified.txt > outputs.sha256
)
echo "Verified both reward workloads in $run"
