#!/usr/bin/env bash
# Read local receipts. No canisters start, no remote requests, no journal changes.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
export CARGO_NET_OFFLINE=true npm_config_offline=true
batch=target/batch-4b0vzruh
sha256sum --strict --quiet --check SHA256SUMS
sha256sum --strict --quiet --check dependencies.sha256
python3 -IB verify.py "$batch" | cmp - evidence.json
python3 -IB viewer.py "$batch" | cmp - replay.html
python3 -IB test_verify.py "$batch"
echo 'Verified the registered upgrade, seven receiver scenarios, 20 certified observations and offline replay.'
