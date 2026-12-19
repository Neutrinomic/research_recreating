#!/usr/bin/env bash
# Run only cached local model checks. No canister installation or network requests.
set -euo pipefail
cd "$(dirname "$0")/../.."
export CARGO_NET_OFFLINE=true
export TLC_JAR="$(realpath "${TLC_JAR:-multidex/target/tools/tla2tools.jar}")"
mkdir -p exchange/target
out=$(mktemp -d "$PWD/exchange/target/pool-closure.XXXXXXXX")
echo "Writing local closure evidence to $out"
python3 -B verification/poolclosure/check.py "$out/full" --jobs 2 --check
mkdir "$out/proof"
cp verification/poolclosure/{PoolClosure.tla,PoolClosure.cfg,Trap.cfg,verification.toml} "$out/proof/"
(
    cd "$out"
    cdk-rsx proof doctor --design-only >doctor.log
    cdk-rsx proof check --design-only --offline --out-dir "$out/checked" >design.log
)
python3 -B - "$out" <<'PY'
import hashlib
import json
from pathlib import Path
import sys
out = Path(sys.argv[1])
full = json.loads((out / 'full/summary.json').read_bytes())
expected = full['model']
report = json.loads((out / 'checked/report.json').read_bytes())
model, trap = report['checks']
if not (report['status'] == 'design-checked' and report['implementation'] == 'unresolved'
        and report['designOnly'] and not report['skipped'] and not report['qualified']
        and model['name'] == 'pool-closure' and model['status'] == 'bounded'
        and model['distinctStates'] == expected['distinctStates']
        and sorted(model['witnesses']) == sorted(expected['witnesses'])
        and trap['name'] == 'closure-trap' and trap['status'] == 'fault-detected'
        and trap['counterexample']['actions'] == ['Lookup', 'Approve', 'Seal']):
    raise ValueError("Unexpected scope or incomplete closure design check")
for check, digest in [(model, expected['config']), (trap, full['controls']['trap']['config'])]:
    raw = (out / 'checked' / check['name'] / 'summary.json').read_bytes()
    evidence = json.loads(raw)
    if not (hashlib.sha256(raw).hexdigest() == check['sha256']
            and check['claims'] == [full['property']] and check['operator'] == full['property']
            and evidence['target'] == 'ic' and evidence['module'] == 'PoolClosure'
            and evidence['configSha256'] == digest and evidence['jarSha256'] == full['jar']
            and all(evidence['sourceSha256'][name + '.tla'] == value
                    for name, value in expected['modules'].items())):
        raise ValueError("Unexpected model, tool or configuration in offline proof report")
print("Local closure design matched. Implementation remains unresolved.")
PY
