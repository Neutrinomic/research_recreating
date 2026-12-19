#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/../../civic"
if [[ -f target/links-env.sh ]]; then source target/links-env.sh; fi
export CIVIC_BUYERS=$2
out=$(realpath -m "$3")
mkdir "$out"
export CIVIC_TICKET_PROFILE_DIR="$out"
export POCKET_IC_INSTRUCTION_PROFILE_MAX_ORIGIN_RANGES=3145728 POCKET_IC_MEMORY_ACCESS_TRACE_LIMIT_MIB=1024
manifest=$(realpath "$1/civic.manifest.json")
cdk-rsx verify "$manifest" >"$out/verify.log" 2>&1
work=$(mktemp -d "$PWD/target/sale-members.XXXXXXXX")
trap 'rm -f "$work/members.mjs" "$work/"{member-index.mjs,index.mjs,trace-reader.mjs,launch.mjs,harness.mjs,ledgers.mjs,sns-rewards.mjs,node_modules}; rmdir "$work"' EXIT
ln -s "$PWD/examples/index.mjs" "$work/index.mjs"
for src in trace-reader.mjs launch.mjs harness.mjs ledgers.mjs sns-rewards.mjs node_modules;do ln -s "$PWD/test/$src" "$work/$src";done
cp "$here/"{member-index,members}.mjs "$work/"
sha256sum "$here"/members.{sh,mjs} "$manifest" "$POCKET_IC_BIN" test/{launch,harness,ledgers,chunks,sns-rewards,trace-reader}.mjs "$here/member-index.mjs" examples/index.mjs test/fixture/ic-icrc1-index-ng.wasm.gz > "$out/pins.txt"
cdk-rsx test --artifact "$manifest" --scenario "$work/members.mjs" --output "$out/receipt.json" >"$out/session.log" 2>&1 || { tail -n 19 "$out/session.log"|cut -c1-195;exit 1; }
sha256sum -c --quiet "$out/pins.txt"
tail -n 5 "$out/session.log"|cut -c1-180
