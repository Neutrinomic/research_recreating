#!/usr/bin/env bash
# Prepare ordinary Civic artifacts for disposable PocketIC sessions.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../civic"
if [[ $# -ne 0 ]]; then
    echo "Usage: bash scripts/prepare-local.sh" >&2
    exit 2
fi
if [[ $(cdk-rsx --version) != "cdk-rsx-cli 0.1.5" ]]; then
    echo 'Install cdk-rsx-cli 0.1.5 to match civic/Cargo.lock.' >&2
    exit 1
fi
node -e 'if (parseInt(process.versions.node) < 24) process.exit(1)' || {
    echo 'Node.js 24 or later is required.' >&2
    exit 1
}
if [[ -z ${POCKET_IC_BIN:-} && -f target/links-env.sh ]]; then
    source target/links-env.sh
fi
if [[ ${POCKET_IC_BIN:-} != /* || ! -x "$POCKET_IC_BIN" ]]; then
    echo 'Set POCKET_IC_BIN to the absolute path of a local profiling build of PocketIC.' >&2
    exit 1
fi
for dir in test examples; do
    npm ci --prefix "$dir" --ignore-scripts --no-audit --no-fund
done
bash test/fetch-ledgers.sh
if [[ ! -e target/fixture/baseline && ! -e target/fixture/candidate ]]; then
    bash test/fixture/build.sh
fi
for version in baseline candidate; do
    (cd "target/fixture/$version" && sha256sum --quiet -c fixture.SHA256SUMS)
done
cdk-rsx takt check-project
build=target/local/build
if [[ ! -e "$build" ]]; then
    cdk-rsx build --locked --out-dir "$build"
fi
# A failed or stale build must stay visible. Never fall back to an older release.
cdk-rsx verify "$build/civic.manifest.json"
echo 'From the repository root, run bash civic-assurance/play.sh members'
