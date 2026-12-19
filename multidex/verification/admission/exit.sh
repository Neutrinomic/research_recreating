#!/usr/bin/env bash
# Supplemental installed test. Run only on a fresh, disposable PocketIC instance.
set -euo pipefail
cd "$(dirname "$0")/../../exchange"
export POCKET_IC_BIN="${POCKET_IC_BIN:-$(command -v pocket-ic)}"
if [[ -z "${POCKET_IC_LIBRARY_PATH:-}" && -d /run/current-system/sw/lib ]]; then
    export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
fi
mkdir -p target
out=$(mktemp -d "$PWD/target/admission-exit.XXXXXXXX")
manifest=artifacts/stall/exchange.manifest.json
mkdir "$out/verification" "$out/exchange"
ln -s "$PWD/test" "$out/exchange/test"
ln -s "$PWD/test/node_modules" "$out/node_modules"
cp ../verification/admission-exit.mjs "$out/verification/"
cdk-rsx test --artifact "$manifest" --scenario "$out/verification/admission-exit.mjs" \
    --output "$out/admission-exit.json" 2>&1 | tee "$out/admission-exit.log"
python3 -B - "$out" <<'PY'
from hashlib import sha256
from pathlib import Path
import json
import sys

out = Path(sys.argv[1])
root = Path('..')
report = json.loads((root / 'results/stall-release.json').read_bytes())
cases = json.loads((root / 'results/stall-cases.json').read_bytes())
scenario = 'verification/admission-exit.mjs'
source = sha256((root / scenario).read_bytes()).hexdigest()
manifest = Path('artifacts/stall/exchange.manifest.json')
wasm = sha256(manifest.with_name('exchange.wasm').read_bytes()).hexdigest()
if (report['manifest'] != sha256(manifest.read_bytes()).hexdigest()
        or report['wasm'] != wasm or cases['manifestSha256'] != report['manifest']
        or report['localReview']['sha256'] != sha256((root / 'results/stall-cases.json').read_bytes()).hexdigest()):
    raise SystemExit('Expected the retained local stall build and its observations')
for location in [out / 'admission-exit.json', root / 'results/stall-admission-exit.json']:
    receipt = json.loads(location.read_bytes())
    if (receipt['status'] != 'PASS' or receipt['assertionsPassed'] is not True
            or receipt['artifact']['sha256'] != report['manifest']
            or receipt['installedWasmSha256'] != wasm
            or receipt['scenario']['sha256'] != source
            or receipt['pocketIc']['sha256'] != cases['reports']['maker-restart']['runner']
            or receipt['ticks']['submitted'] != 133):
        raise SystemExit(f'Unexpected supplemental receipt at {location}')
expected = dict(observations=[['OPV',7,0],['OVP',7,0],['POV',7,0],['PVO',6,0],['VOP',0,6],['VPO',6,0]],
                withdrawals=6, net='60054000', finalAlice='0', makerHeld='1271270000', ledgerBlocks=15)
rows = [json.loads(line) for line in (out / 'admission-exit.log').read_text().splitlines() if line.startswith('{')]
if rows != [expected]:
    raise SystemExit('Unexpected withdrawal outcomes')
print('Confirmed six serial orders on the pinned local image')
PY
