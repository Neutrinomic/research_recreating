#!/usr/bin/env bash
# Start a disposable DAO using the prepared ordinary image and simulated callers.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
if [[ ! -t 0 || ! -t 1 ]]; then
    echo "Open this session in an interactive terminal with /dev/tty." >&2
    exit 2
fi
if [[ -f target/links-env.sh && -z "${POCKET_IC_BIN:-}" ]]; then
    source target/links-env.sh
fi
manifest=${1:-}
if [[ -z "$manifest" ]]; then
    builds=(civic-v12-checks civic-v11-checks civic-v10-checks civic-v9-checks civic-v8-checks civic-reserved civic-exit civic-merge civic-recovery civic-custody civic-release sns-run)
    if [[ "${CIVIC_REWARDS:-0}" != 1 ]]; then builds+=(journey-run); fi
    for build in "${builds[@]}"; do
        candidate="target/$build/build/civic.manifest.json"
        if [[ -f "$candidate" ]]; then
            manifest=$candidate
            break
        fi
    done
    if [[ -z "$manifest" ]]; then
        echo 'No local Civic build found. Pass the prepared manifest path to examples/play-local.sh.' >&2
        exit 1
    fi
fi
cdk-rsx verify "$manifest"
for dir in test examples; do
    if [[ ! -d "$dir/node_modules/@icp-sdk/core" ]]; then
        npm ci --prefix "$dir" --ignore-scripts --no-audit --no-fund
    fi
done
reports="$(mktemp -d "$PWD/target/play-XXXXXXXX")"
echo "Local test assets only. Type help for commands or quit to finish."
CIVIC_INTERACTIVE=1 cdk-rsx test --artifact "$manifest" --scenario examples/try-civic.mjs --output "$reports/test.json"
