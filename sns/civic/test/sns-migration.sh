#!/usr/bin/env bash
# Run from the Civic workspace with the original build receipts in place.
# All three rehearsals run on disposable PocketIC instances.
set -euo pipefail
if (( $# < 1 || $# > 2 )); then
  echo 'Usage: bash test/sns-migration.sh CANDIDATE_MANIFEST [NEW_OUTPUT_DIRECTORY]' >&2
  exit 2
fi
candidate=$(realpath "$1")
if (( $# == 2 )); then
  mkdir "$2"
  out=$(realpath "$2")
fi
cd "$(dirname "$0")/.."
if [[ -f target/links-env.sh ]]; then source target/links-env.sh; fi
: "${POCKET_IC_BIN:?Use local PocketIC}"
[[ "$(cdk-rsx --version)" == "cdk-rsx-cli 0.1.5" ]]
if (( $# == 1 )); then out=$(mktemp -d "$PWD/target/sns-keep.XXXXXXXX"); fi
echo "$out"
baseline=target/journey-run/build/civic.manifest.json
unsupported=target/approved-run/build/civic.manifest.json
build=$(dirname "$candidate")
printf '%s  %s\n' \
   6c2f9f99a2b3ecee9b42766434e15ad654bec511d4bcadb05ce7f3903247e4a1 "$baseline" \
   aa240f008907cf1e2f4509a87bf31b48c3baf813b1924c98e9dd796e0a6e1e17 "$unsupported" \
   | sha256sum --quiet --check -
sha256sum test/sns-migration.{mjs,sh} "$baseline" "$candidate" "$unsupported" \
  "$(command -v cdk-rsx)" "$POCKET_IC_BIN" \
  {target/journey-run/build,target/approved-run/build,"$build"}/civic.{wasm,wire.json,wire.ts,wire.runtime.mjs,wire.codec.mjs} \
  target/ledgers/{ledger-canister,ic-icrc1-ledger}.wasm.gz \
  target/fixture/{baseline,candidate}/fixture.{wasm,manifest.json,wire.json,wire.runtime.mjs,wire.ts} \
  test/{chunks.mjs,harness.mjs,ledgers.mjs,launch.mjs,package-lock.json,fixture/load.mjs,cert/history.mjs} \
  > "$out/inputs.sha256"
cdk-rsx upgrade preflight --baseline "$baseline" --candidate "$candidate" > "$out/preflight.json"
rehearse() {
  local scenario=$1 original=$2
  shift 2
  echo "$scenario"
  cdk-rsx upgrade rehearse --baseline "$original" --candidate "$candidate" \
      --scenario test/sns-migration.mjs --output "$out/$scenario.json" "$@" \
      >"$out/$scenario.log" 2>&1 || { tail -30 "$out/$scenario.log" | cut -c1-240; exit 1; }
  tail -1 "$out/$scenario.log"
}
rehearse blocked "$baseline" --expect-rejection 'unfinished workflows or calls'
rehearse retained "$baseline"
rehearse unsupported "$unsupported" --expect-rejection 'root catalog rejected'
sha256sum --quiet --check "$out/inputs.sha256"
python3 - "$out" "$candidate" "$baseline" "$unsupported" <<'PY'
from hashlib import sha256
import json
import os
from pathlib import Path
import sys

out, candidate, baseline, unsupported = map(Path, sys.argv[1:])
def load(path):
    return json.loads(path.read_bytes())
def digest(path):
    return sha256(path.read_bytes()).hexdigest()
def require(value):
    if not value:
        raise ValueError(f'Unexpected migration evidence in {out}')

preflight = load(out/'preflight.json')
target = load(candidate)['wasmSha256']
runtime = digest(Path(os.environ['POCKET_IC_BIN']))
require(preflight['status'] == 'compiler-policy-match' and preflight['candidate']['wasm_sha256']==target)
for name, original, refusal in [('blocked',baseline,'unfinished workflows or calls'),
                                ('retained',baseline,None), ('unsupported',unsupported,'root catalog rejected')]:
    record = load(out/(name+'.json'))
    require(record['status']=='PASS' and record['baseline']['sha256']==digest(original))
    require(record['pocketIc']['sha256']==runtime)
    ticks = record['ticks']
    require(ticks['submitted']>0 and ticks['completed']==ticks['asynchronous'])
    require(record['scenario']['sha256']==digest(Path('test/sns-migration.mjs')))
    stage, = record['stages']
    require(stage['step']==1 and stage['preflight']['status']=='compiler-policy-match')
    require(stage['verified'] and stage['candidate']['sha256']==digest(candidate))
    require(stage['preflight']['candidate']['wasm_sha256']==target)
    require(stage['preflight']['baseline']['wasm_sha256']==load(original)['wasmSha256'])
    if refusal:
        require(refusal in stage['rejection'] and stage['stableUnchanged'])
    else:
        require('rejection' not in stage)
    lines = (out/(name+'.log')).read_text().splitlines()
    def event(tag):
        row, = [line[len(tag):] for line in lines if line.startswith(tag)]
        return json.loads(row)
    held = event('Blocked KEEP verified ')
    require(held['hash']==load(original)['wasmSha256'] and held['block']=='9' and held['operation']=='2')
    require(held['recipient']=='16666666646666' and held['reserved']==('7' if original==unsupported else '12'))
    if name=='blocked':
        continue
    final = event('Catalog rollback verified ' if refusal else 'Drained KEEP verified ')
    require(final['candidate']==target and final['baseline']==held['hash'])
    require(final['grant']=='10' and final['refund']=='20' and len(final['journals'])==6)
    require([(j['role'],j['chain']) for j in final['journals']]==[
        ('governance',1),('governance',3),('governance',4),('swap',2),('swap',3),('root',5)])
    require(all(j['cap']['reserved']=='0' and int(j['cap']['written'])>0
                and len(bytes.fromhex(j['hash']))==32 for j in final['journals']))
    if refusal:
        require(final['rejected']==['governance','swap','root'])
        require(final['ledger']==dict(blocks='11', supply='124999999910000'))
    else:
        require(final['oldClientMethods']==61 and final['newClientMethods']>61)
        require(final['offeredRate']=='500' and final['retainedRate']=='0')
        require(final['split']['block']=={'some':'11'} and final['split']['child']=='7')
        require(final['split']['gross']=='2000000000' and final['split']['fee']=='10000')
        require(final['partial']['block']=={'some':'12'} and final['partial']['generation']=='1')
        require(final['ledger']==dict(blocks='13', supply='124999999890000'))
print('PASS  Blocked payout, populated conversion, split, partial exit and unsupported catalog rollback.')
PY
(cd "$out" && sha256sum {blocked,retained,unsupported}.{json,log} preflight.json inputs.sha256 > reports.sha256)
