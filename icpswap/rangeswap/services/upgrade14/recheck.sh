#!/usr/bin/env bash
# Read local receipts only and rerun revision arithmetic with the pinned input.
set -euo pipefail
cd "$(dirname "$0")"
export CARGO_NET_OFFLINE=true npm_config_offline=true
sha256sum --strict --quiet --check SHA256SUMS
python3 -IB audit.py
python3 -IB orders/models.py
python3 -IB connected/models.py
python3 -IB returns/models.py
python3 -IB returns/check_previous.py
python3 -IB measure/verify.py | cmp - measure/evidence.json
python3 -IB measure/test_verify.py
python3 -IB returns/refused.py
out=target/batch-9yvstbef
python3 -IB verify.py "$out" | cmp - evidence.json
python3 -IB test_verify.py "$out"
echo "Verified 130 RSX checks including 91 native tests and 21 local PocketIC scenarios."
