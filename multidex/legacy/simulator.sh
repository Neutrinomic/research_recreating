#!/usr/bin/env bash
# Use the recorded simulator build without changing the historical runners.
set -euo pipefail
if [[ $# != 1 || ! $1 =~ ^(verify|demo|grant)$ ]]; then
    echo "Usage: $0 {verify|demo|grant}" >&2
    exit 2
fi

cd "$(dirname "$0")/../multidex"
manifest=artifacts/simulator/multidex.manifest.json
if [[ ! -r $manifest ]]; then
    echo "Missing multidex/$manifest. See legacy/README.md for fresh builds." >&2
    exit 1
fi

# SHA-256 values from multidex/verification/SIMULATOR.md.
sha256sum --check <<'SUMS'
e6d420bc422dfc7704286cdc79b0209b83380f5022800375d549d260556ab393  artifacts/simulator/multidex.manifest.json
b9a6a9fd5cd4262173be894d58c345eead755bd27e51e826487efef7123d0ebc  artifacts/simulator/multidex.wasm
SUMS

case "$1" in
    verify) exec cdk-rsx verify "$manifest" ;;
    demo)   exec node test/demo.mjs --artifact "$manifest" ;;
    grant)  exec bash verification/grant.sh "$manifest" ;;
esac
