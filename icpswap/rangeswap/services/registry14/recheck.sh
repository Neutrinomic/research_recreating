#!/usr/bin/env bash
# Read local receipts only. Inspect the pinned verification scripts before use.
set -euo pipefail
cd "$(dirname "$0")"
sha256sum --quiet --check SHA256SUMS
python3 -I -B proofs.py | cmp - proofs.json
python3 -I -B rebuild_check.py | cmp - rebuilt.json
python3 -I -B authority/verify.py | cmp - authority/evidence.json
python3 -I -B regression.py | cmp - regression.json
python3 -I -B installed/verify.py | cmp - installed/evidence.json
python3 -I -B reconnect/run.py | cmp - reconnect/evidence.json
python3 -I -B owner/verify.py | cmp - owner/evidence.json
python3 -I -B ledgers/verify.py --json | cmp - ledgers/evidence.json
(cd registry-archive && sha256sum --quiet --check SHA256SUMS && python3 -I -B verify.py | cmp - archive.json)
(cd profile && dir=target/run.oCIf2qLC && sha256sum --quiet --check inputs.sha256 && (cd "$dir" && sha256sum --quiet --check checksums) && python3 -I -B verify.py "$dir" | cmp - "$dir/measured.json")
python3 -I -B pool/rehearsal/verify.py --json | cmp - pool/rehearsal/evidence.json
python3 -I -B pool/test_verify.py
python3 -I -B pool/verify.py | cmp - pool/archive.json
echo "Verified both registry images, the five pool pairs, models, local scenarios and measurements."
