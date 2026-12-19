#!/usr/bin/env bash
# Suppress one pause, one pause receipt and one resume in a disposable copy.
set -euo pipefail
cd "$(dirname "$0")/.."
app=$PWD
run=$(mktemp -d "$app/target/upgrade-fault.XXXXXXXX")
printf 'Upgrade dispatch rehearsal in %s\n' "$run"
mkdir "$run/input"
cp -R {Cargo.toml,Cargo.lock,rust-toolchain.toml,build.rs,src} "$run/input/"
export CARGO_TARGET_DIR="$app/target/return-wasm-cache"
(
    cd "$run/input"
    sha256sum src/workflows/upgrade/operations.rs > "$run/before.sha256"
    python3 - <<'PY'
from pathlib import Path
p=Path('src/workflows/upgrade/operations.rs')
s=p.read_text()
a="match management::pause(job.spec.app, true).await {"
b="if input.paused && management::pause(job.spec.app, false).await != Ok(true) {"
assert s.count(a) == s.count(b) == 1
s=s.replace(a,'''if id == 1 {
                api::debug_print("CIVIC_PAUSE_NOT_SENT");
                return Reply::Unknown;
            }
            if id == 2 {
                assert!(management::pause(job.spec.app, true).await.unwrap());
                api::debug_print("CIVIC_PAUSE_REPLY_LOST");
                return Reply::Unknown;
            }
            '''+a)
s=s.replace(b,'''if input.id == 2 && input.paused {
                api::debug_print("CIVIC_RESUME_NOT_SENT");
                return Reply::Unknown;
            }
            '''+b)
p.write_text(s)
PY
    sha256sum src/workflows/upgrade/operations.rs > "$run/injected.sha256"
    cdk-rsx build --offline --locked --archive-sources --out-dir "$run/build"
    cdk-rsx verify "$run/build/civic.manifest.json"
) 2>&1 | tee "$run/build.log"
cdk-rsx test --artifact "$run/build/civic.manifest.json" --scenario test/upgrade-fault.mjs \
    --output "$run/installed.json" 2>&1 | tee "$run/installed.log"
for marker in CIVIC_PAUSE_NOT_SENT CIVIC_PAUSE_REPLY_LOST CIVIC_RESUME_NOT_SENT; do
    test "$(grep -Fc "$marker" "$run/installed.log")" = 1
done
