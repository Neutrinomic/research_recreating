#!/usr/bin/env bash
# Requires the local, seeded profile image and instrumented PocketIC.
set -euo pipefail
manifest=$(realpath "$1")
out=$(realpath -m "$2")
cd "$(dirname "$0")/.."
if [[ -f target/links-env.sh ]];then source target/links-env.sh;fi
mkdir "$out"
python3 - "$manifest" <<'PY'
import json,sys
m=json.load(open(sys.argv[1]))
if m['features']!=['load-test'] or not m['sourceUnchangedDuringBuild']:raise SystemExit('load-test image required')
PY
export CIVIC_SNS_SCALE_DIR="$out"
export POCKET_IC_INSTRUCTION_PROFILE_MAX_ORIGIN_RANGES=3145728
export POCKET_IC_MEMORY_ACCESS_TRACE_LIMIT_MIB=1024
sha256sum "$manifest" "$(dirname "$manifest")/civic.wasm" "$POCKET_IC_BIN" "$(command -v cdk-rsx)" test/{metadata-scale.sh,metadata-scale.mjs,metadata.mjs,harness.mjs,launch.mjs,package-lock.json,trace-reader.mjs,fixture/ic-icrc1-index-ng.wasm.gz} examples/metadata.mjs >"$out/inputs.sha256"
cdk-rsx verify "$manifest" >"$out/verify.log"
for count in 1000 10000; do
  CIVIC_SNS_COUNT="$count" cdk-rsx test --artifact "$manifest" --scenario test/metadata-scale.mjs --output "$out/$count.json" >"$out/$count.log" 2>&1 || { tail -n 19 "$out/$count.log" |cut -c1-172;exit 1; }
  tail -n 2 "$out/$count.log" |cut -c1-178
  cdk-rsx profile symbolize --artifact "$manifest" --trace "$out/$count-trace.json.gz" --output "$out/$count-source.json"
done
cdk-rsx profile view "$out/10000-source.json" --baseline "$out/1000-source.json" --tab compare --output "$out/comparison.html"
sha256sum --quiet --check "$out/inputs.sha256"
