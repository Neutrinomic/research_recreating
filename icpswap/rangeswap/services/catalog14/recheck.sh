#!/usr/bin/env bash
# Read local receipts, run native checks and replay the integer proof. No deployment.
set -euo pipefail
cd "$(dirname "$0")"
export CARGO_NET_OFFLINE=true npm_config_offline=true
sha256sum --quiet -c SHA256SUMS
(cd archive; sha256sum --quiet -c SHA256SUMS; python3 -I -B verify.py | cmp - archive.json)
(cd continuity; python3 -I -B run.py | cmp - evidence.json)
(cd managed; sha256sum --quiet -c inputs.sha256 evidence.sha256; python3 -I -B verify.py | cmp - result.json)
(cd storage; out=target/run.SEjorRG8; (cd "$out"; sha256sum --quiet -c checksums); python3 -I -B verify.py "$out" | cmp - "$out/measured.json")
(cd pressure/target/run.MK1YoVUi; sha256sum --quiet -c checksums)
(cd profile; out=target/run.ykxkbPKF; sha256sum --quiet -c inputs.sha256; (cd "$out"; sha256sum --quiet -c checksums); python3 -I -B verify.py "$out" | cmp - "$out/measured.json")
(cd wallet; sha256sum --quiet -c proof/dependencies.sha256; node --test reader.test.mjs wire.test.mjs)
node --test sync/operator.test.mjs roster/reader.test.mjs
z3 ../../verification/catalog14_bounds/Catalog.smt2 | cmp - ../../verification/catalog14_bounds/target/bounds.log
(cd ../index; export CARGO_TARGET_DIR="$(realpath ../catalog14/target/native)"; cargo fmt --check; cargo clippy --locked --offline --all-targets -- -D warnings; cargo test --locked --offline --lib)
python3 -I -B verify.py | cmp - evidence.json
python3 -I -B controls.py
echo 'Verified the local catalog receipts, installed release and owner and operator behavior.'
