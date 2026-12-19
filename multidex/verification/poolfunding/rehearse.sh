#!/usr/bin/env bash
# Independent offline reference and design checks. No exchange installation.
set -euo pipefail
cd "$(dirname "$0")/../.."
export CARGO_NET_OFFLINE=true
export TLC_JAR="$(realpath "${TLC_JAR:-multidex/target/tools/tla2tools.jar}")"
mkdir -p exchange/target
out=$(mktemp -d "$PWD/exchange/target/pool-check.XXXXXXXX")
echo "Writing local pool evidence to $out"
python3 -B verification/poolreference/replay.py --check >"$out/reference.json"
cmp "$out/reference.json" verification/poolreference/replay.json
node verification/poolreference/client/replay.mjs --check
python3 -B verification/poolbounds/check.py --check
python3 -B verification/poolfunding/check.py "$out/full" --jobs 2 --check
mkdir "$out/proof"
cp verification/poolfunding/{PoolFunding.tla,PoolFunding.cfg,Trap.cfg,verification.toml} "$out/proof/"
(
    cd "$out"
    cdk-rsx proof doctor --design-only >doctor.log
    cdk-rsx proof check --design-only --offline --out-dir "$out/checked" >design.log
)
python3 -B - "$out/checked/report.json" <<'PY'
import json
from pathlib import Path
import sys
report = json.loads(Path(sys.argv[1]).read_bytes())
model, trap = report['checks']
if not (report['status'] == 'design-checked' and report['implementation'] == 'unresolved'
        and report['designOnly'] and not report['skipped'] and not report['qualified']
        and model['name'] == 'pool-funding' and model['status'] == 'bounded'
        and model['distinctStates'] == 305 and len(model['witnesses']) == 5
        and trap['name'] == 'pool-trap' and trap['status'] == 'fault-detected'):
    raise ValueError("Unexpected scope or incomplete pool design check")
print("Local pool design matched. Implementation remains unresolved.")
PY
