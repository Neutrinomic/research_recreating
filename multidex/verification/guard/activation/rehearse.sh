#!/usr/bin/env bash
# No deployment. Assemble the design workspace from the reviewed local plan.
set -euo pipefail
cd "$(dirname "$0")"
export CARGO_NET_OFFLINE=true
export TLC_JAR="$(realpath ../../../multidex/target/tools/tla2tools.jar)"
out=$(mktemp -d "${TMPDIR:-/tmp}/guard-activation.XXXXXXXX")
echo "Writing local guard activation evidence to $out"
mkdir "$out/proof"
cp GuardActivation.tla GuardActivation.cfg verification.toml "$out/proof/"
for fault in $(sed -n 's/^name = "activation-\([a-z]*\)"/\1/p' verification.toml); do
    sed "s/\"none\"/\"$fault\"/" GuardActivation.cfg > "$out/proof/$fault.cfg"
done
(
    cd "$out"
    cdk-rsx proof doctor --design-only >doctor.log
    cdk-rsx proof check --design-only --offline --out-dir "$out/checked" >design.log
)
python3 -B check.py "$out"
