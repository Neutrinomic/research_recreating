#!/usr/bin/env bash
# Run from a prepared Civic checkout with POCKET_IC_BIN set. Inject the
# callback trap only into a disposable copy. The ordinary Wasm is untouched.
set -euo pipefail
cd "$(dirname "$0")/.."
app=$PWD
mkdir -p target
run=$(mktemp -d "$app/target/return-fault.XXXXXXXX")
printf 'Controller return rehearsal in %s\n' "$run"
mkdir "$run/input"
cp -R {Cargo.toml,Cargo.lock,rust-toolchain.toml,build.rs,src} "$run/input/"
export CARGO_TARGET_DIR="$app/target/return-wasm-cache"
(
    cd "$run/input"
    sha256sum src/workflows/return_app/operations.rs > "$run/before.sha256"
    python3 - <<'PY'
from pathlib import Path
p = Path('src/workflows/return_app/operations.rs')
source = p.read_text()
needle = 'let _ = custody_ic::restore(input.app, origin.controllers.clone()).await;'
if source.count(needle) != 1:
    raise SystemExit('Expected one controller update in the return handler')
p.write_text(source.replace(needle, '''api::debug_print("CIVIC_RETURN_SETTINGS_SENT");
            if custody_ic::restore(input.app, origin.controllers.clone()).await.is_ok() {
                panic!("CIVIC_RETURN_TRAP_AFTER_SUCCESS");
            }'''))
PY
    sha256sum src/workflows/return_app/operations.rs > "$run/injected.sha256"
    cdk-rsx build --offline --locked --archive-sources --out-dir "$run/build"
    cdk-rsx verify "$run/build/civic.manifest.json"
) 2>&1 | tee "$run/build.log"

cdk-rsx test --artifact "$run/build/civic.manifest.json" --scenario test/return-fault.mjs \
    --output "$run/installed.json" 2>&1 | tee "$run/installed.log"
for marker in CIVIC_RETURN_SETTINGS_SENT CIVIC_RETURN_TRAP_AFTER_SUCCESS; do
    if [[ $(grep -Fc "$marker" "$run/installed.log") != 2 ]]; then
        echo "Expected exactly one $marker per app" >&2
        exit 1
    fi
done
