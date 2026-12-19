#!/usr/bin/env bash
# Check the actual registered graph and its local settlement model.
set -euo pipefail
cd "$(dirname "$0")/../../.."
manifest="${1:-artifacts/markets/exchange.manifest.json}"
jar="${TLC_JAR:-$PWD/../multidex/target/tools/tla2tools.jar}"
if [[ ! -r "$jar" ]]; then
    echo "Set TLC_JAR to an absolute path for TLA+ tools 1.7.4." >&2
    exit 1
fi
if [[ ! -r "$manifest" ]]; then
    echo "Build the exchange first, or pass its manifest as the first argument." >&2
    exit 1
fi
mkdir -p target
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/target}"
run=$(mktemp -d "$PWD/target/settlement.XXXXXXXX")
# A frozen build must use the exact graph and model paths in its receipt.
flow=$(python3 - "$manifest" <<'PYTHON'
import json
import sys
from pathlib import Path
build = json.loads(Path(sys.argv[1]).read_text())["canonicalBuild"]
print(Path(build["manifest_path"]).parent / "src/workflows/settlement")
PYTHON
)
echo "Checking $flow and writing evidence under $run"
cdk-rsx prove --build-manifest "$manifest" --workflow "$flow/settlement.takt.json" \
    --tlc-jar "$jar" --compose 2 --interleave \
    --operations "$flow/SettlementOps.tla" --invariants "$flow/SettlementSafety.tla" \
    --witness NeverBoth --witness NeverReplay --witness NeverCollision \
    --witness NeverRecovered --witness NeverBlocked --witness NeverRolledBack \
    --bounded --out-dir "$run/proof"
echo "Bounded settlement check complete. Review open obligations in $run/proof/report.json"
