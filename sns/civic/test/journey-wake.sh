#!/usr/bin/env bash
# Run in Civic with POCKET_IC_BIN set and the ordinary test fixtures prepared.
# Default checks recovery. To reproduce the lost-wake control on an older
# source snapshot use test/journey-wake.sh --expect-lost /path/to/old/civic.
set -euo pipefail
cd "$(dirname "$0")/.."
mode=recover
if [[ ${1:-} == --expect-lost ]]; then mode=lost; shift; fi
if (( $# > 1 )); then echo "usage: $0 [--expect-lost] [source-directory]" >&2; exit 2; fi
app=$PWD
src=$(cd "${1:-.}" && pwd)
mkdir -p target
run=$(mktemp -d "$app/target/journey-wake-$mode.XXXXXXXX")
printf 'Wake rehearsal (%s) in %s\n' "$mode" "$run"
mkdir "$run/source"
cp -R "$src"/{Cargo.toml,Cargo.lock,rust-toolchain.toml,build.rs,src} "$run/source/"
export CARGO_TARGET_DIR="$app/target/journey-wake-cache"
(
    cd "$run/source"
    sha256sum src/lib.rs src/council/ballot.rs src/swap/mod.rs > "$run/before.sha256"
    # Change only the disposable copy. The first due swap and first due
    # roll trap before any business work or await. PocketIC advances past
    # each marker second before delivering the next scheduled wake.
    python3 - <<'PY'
from pathlib import Path
for file, signature, second, role in [
    ('src/swap/mod.rs', 'pub(crate) async fn advance(c: Network) {', 61, 'swap'),
    ('src/council/ballot.rs', 'pub(crate) fn advance() {', 244, 'governance'),
]:
    path = Path(file)
    text = path.read_text()
    if text.count(signature) != 1:
        raise SystemExit(f'Expected one {role} advance function')
    fault = f'''
    if crate::now() == crate::config().opens + {second} {{
        panic!("CIVIC_WAKE_TRAP_{role}");
    }}'''
    path.write_text(text.replace(signature, signature + fault))
PY
    cdk-rsx build --offline --locked --archive-sources --out-dir "$run/build"
    cdk-rsx verify "$run/build/civic.manifest.json"
) 2>&1 | tee "$run/build.log"

CIVIC_WAKE_MODE="$mode" cdk-rsx test --artifact "$run/build/civic.manifest.json" \
    --scenario test/journey-wake.mjs --output "$run/installed.json" 2>&1 | tee "$run/installed.log"
for role in swap governance; do
    grep -Fq "CIVIC_WAKE_TRAP_$role" "$run/installed.log" || {
        echo "Missing trap evidence for $role" >&2
        exit 1
    }
done
