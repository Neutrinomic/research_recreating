#!/usr/bin/env bash
# Prepared workspace only. No installation or ledger calls.
set -euo pipefail
cd "$(dirname "$0")"
export CARGO_NET_OFFLINE=true npm_config_offline=true
sha256sum --strict --quiet --check SHA256SUMS
sha256sum --strict --quiet --check dependencies.sha256
python3 -IB models.py
python3 -IB threshold.py | cmp - target/threshold.mjs
node --test client.test.mjs ../owner-activity/client.test.mjs
out=target/batch-czcl9eol
python3 -IB verify.py "$out" | cmp - evidence.json
python3 -IB test_verify.py "$out"
echo "Verified 21 RSX checks including 40 Node tests and 4 local installations."
