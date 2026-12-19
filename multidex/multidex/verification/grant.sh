#!/usr/bin/env bash
# Check the registered Takt graph and the first open entitlement on two lanes.
# Run after building the canister. Optionally supply another build manifest.
set -euo pipefail
cd "$(dirname "$0")/.."
manifest="${1:-artifacts/multidex.manifest.json}"
jar="${TLC_JAR:-$PWD/target/tools/tla2tools.jar}"
if [[ ! -r "$jar" ]]; then
    echo "Set TLC_JAR to an absolute path for TLA+ tools 1.7.4. See README.md." >&2
    exit 1
fi
if [[ ! -r "$manifest" ]]; then
    echo "Build multidex first. The proof requires the completed build manifest $manifest." >&2
    exit 1
fi
mkdir -p target
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/target}"
run=$(mktemp -d "$PWD/target/grant.XXXXXXXX")
# The build may have isolated sources in a frozen directory. RSX verifies
# both the canonical source paths and the hashes in that receipt.
flow=$(python3 - "$manifest" <<'PYTHON'
import json
import sys
from pathlib import Path

build = json.loads(Path(sys.argv[1]).read_text())["canonicalBuild"]
print(Path(build["manifest_path"]).parent / "src/workflows/grant")
PYTHON
)
echo "Checking grant graph from $flow"
echo "Writing grant evidence under $run"
cdk-rsx prove --build-manifest "$manifest" --workflow "$flow/grant.takt.json" \
    --tlc-jar "$jar" --compose 2 --interleave \
    --operations "$flow/GrantOps.tla" --invariants "$flow/GrantSafety.tla" \
    --witness NeverShared --witness NeverSeparate --witness NeverRefused \
    --witness NeverBlocked --witness NeverReserved --bounded --out-dir "$run/proof"
echo "Bounded grant model checked. Review the remaining implementation obligations in $run/proof/report.json"
