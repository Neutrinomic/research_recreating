#!/usr/bin/env bash
# Verify recorded evidence on the prepared local host. No installation.
set -euo pipefail
cd "$(dirname "$0")"
unset NODE_OPTIONS
export CARGO_NET_OFFLINE=true npm_config_offline=true RUSTUP_NO_UPDATE_CHECK=1
sha256sum --strict --quiet --check SHA256SUMS
sha256sum --strict --quiet --check dependencies.sha256
python3 -IB stage.py --verify-only | cmp - pins.json
python3 -IB registry/stage.py --verify-only | cmp - registry/target/exact/preflight.log
python3 -IB models.py
python3 -IB arithmetic.py | cmp - target/arithmetic.json
python3 -IB cursor.py | cmp - target/cursor.json
node --test client.test.mjs
out=target/batch-w2554njy
python3 -IB verify.py "$out" | cmp - evidence.json
python3 -IB test_verify.py "$out"
python3 -IB profile/verify.py > /dev/null
(
    cd regressions
    sha256sum --strict --quiet --check pins.sha256
    sha256sum --strict --quiet --check evidence.sha256
)
echo "Verified C15 and V7 releases, 25 RSX checks, local fee observations and recorded comparisons."
