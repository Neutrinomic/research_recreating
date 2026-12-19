#!/usr/bin/env bash
# Prepared workspace only. Local reads and optional disposable PocketIC scenarios.
set -euo pipefail
cd "$(dirname "$0")"
if (( $# > 1 )) || [[ $# -eq 1 && $1 != --fresh ]]; then
    echo "usage: bash services/journeys15/recheck.sh [--fresh]" >&2
    exit 2
fi
umask 077
export CARGO_NET_OFFLINE=true npm_config_offline=true
sha256sum --strict --quiet -c SHA256SUMS
python3 -I -B verify.py | cmp - evidence.json
python3 -I -B model_check.py | cmp - model.json
python3 -I -B test_verify.py
echo 'Verified two batches of 22 cases, the delivery model and the separate installed delivery check.'
if (( $# == 0 )); then exit 0; fi

out=$(mktemp -d "$PWD/target/repeat.XXXXXXXX")
python3 -I -B campaign.py run | tee "$out/campaign.log"
read -r run < "$out/campaign.log"
python3 -I -B verify.py "$(basename "$run")" > "$out/replay.json"
python3 -I -B - "$out/replay.json" <<'PY'
import json
from pathlib import Path
import sys
a,b=(json.loads(Path(f).read_bytes()) for f in ('evidence.json',sys.argv[1]))
for data in a,b:
    del data['batches']
if a!=b:
    raise ValueError('repeated observations')
PY
python3 -I -B proof_run.py | tee "$out/models.log"
read -r checks < "$out/models.log"
python3 -I -B model_check.py "$checks" | cmp - model.json
sha256sum --strict --quiet -c SHA256SUMS
echo "Fresh campaign, model and installed check reproduced the observations. See $out."
