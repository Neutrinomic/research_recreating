#!/usr/bin/env bash
# Run from any directory. Each check writes to a new directory under target.
set -euo pipefail
cd "$(dirname "$0")/.."
export TLC_JAR="${TLC_JAR:-$PWD/target/tools/tla2tools.jar}"
if [[ ! -r "$TLC_JAR" ]]; then
    echo "Set TLC_JAR to an absolute path for TLA+ tools 1.7.4. See README.md." >&2
    exit 1
fi
mkdir -p target
run=$(mktemp -d "$PWD/target/check.XXXXXXXX")
echo "Writing evidence under $run"
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$run/application"
python3 proof/arithmetic/check.py "$run/arithmetic"
python3 proof/vault/check.py "$run/vault"
python3 proof/insurance/check.py "$run/insurance"
python3 proof/reserves/check.py "$run/reserves"
python3 proof/incentives/check.py "$run/incentives"
python3 verification/check_catalog.py "$run/sdk-tla" --jobs 4
python3 verification/check_sdk_smt.py --out-dir "$run/sdk-smt"
python3 verification/summary.py "$run" "$@"
echo "All design checks completed under $run"
