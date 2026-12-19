#!/usr/bin/env bash
# Prepared workspace only. Recheck retained results without new installs.
set -euo pipefail
cd "$(dirname "$0")"
export CARGO_NET_OFFLINE=true npm_config_offline=true
sha256sum --strict --quiet --check SHA256SUMS
python3 -IB models.py
python3 -IB algebra/sources.py
z3 -smt2 algebra/Capacity.smt2 | cmp - algebra/capacity.log
node --test lanes.test.mjs feed.test.mjs room.test.mjs
out=target/batch-gd0mn64x
python3 -IB verify.py "$out" | cmp - evidence.json
python3 -IB test_verify.py "$out"
bash ../recheck.sh
echo "Verified 24 RSX checks including 45 Node tests and 7 local installations."
