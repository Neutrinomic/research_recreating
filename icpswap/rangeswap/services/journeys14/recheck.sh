#!/usr/bin/env bash
# Prepared workspace only. Local evidence and read-only CLI verification.
set -euo pipefail
cd "$(dirname "$0")"
if (( $# > 1 )) || [[ $# -eq 1 && $1 != --full ]]; then
    echo "usage: bash services/journeys14/recheck.sh [--full]" >&2
    exit 2
fi
export CARGO_NET_OFFLINE=true npm_config_offline=true
sha256sum --quiet -c SHA256SUMS
python3 -I -B exact/offline.py
(cd rebuild && sha256sum --quiet -c SHA256SUMS)
(cd trader && sha256sum --quiet -c inputs.sha256 && python3 -I -B scenario.py | cmp - registered.mjs)
for name in exact rebuild trader creator wallet returns fees market; do
    (cd "$name"; python3 -I -B verify.py | cmp - evidence.json)
    echo "Checked $name"
done
python3 -I -B trader/threshold.py | cmp - trader/threshold.json
python3 -I -B trader/proof.py | cmp - trader/proof.json
python3 -I -B returns/test_verify.py
python3 -I -B fees/test_verifier.py
python3 -I -B test_check.py
python3 -I -B check.py | cmp - evidence.json
echo "Checked the 22 local journeys against the original 263 public methods."
if (( $# == 0 )); then exit 0; fi
(
    cd ../owner-activity
    sha256sum --quiet -c proof/pins.sha256
    python3 -I -B verify_archive.py --logs target/build-a663kpx2 | cmp - archive.json
    python3 -I -B recheck.py
    python3 -I -B controls.py
    test -f target/holdings14.mjs
    python3 -I -B prepare_discovery.py
    python3 -I -B supplements.py
    python3 -I -B regression/verify.py
    python3 -I -B benchmark.py | cmp - benchmark.json
    (cd cost && sha256sum --quiet -c SHA256SUMS && node compare.mjs | cmp - results.json)
)
bash ../registry14/recheck.sh
bash ../catalog14/recheck.sh
(
    cd ../../..
    python3 -I -B tools/inventory.py /tmp/icpswap-research.gI7CAjfA/icpswap-v3-service \
        --check --self-test --verify-evidence
)
echo "Checked additional owner, registry, catalog and source inventory evidence."
