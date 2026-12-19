#!/usr/bin/env bash
# Quick local checks. The full qualification needs historical build bundles.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
case "${1:-}" in
    ''|--installed) ;;
    *) echo 'Usage: bash scripts/check-local.sh [--installed]' >&2; exit 2 ;;
esac
[[ $# -le 1 ]] || exit 2
bash civic-assurance/test_play.sh
python3 -B civic-assurance/test_check.py
node --test civic/examples/ballot-guide.test.mjs civic-assurance/recovery/continue.test.mjs

source civic-assurance/local-build.sh
enter_civic
# Use the repository toolchain even if PATH contains an unrelated cargo shim.
(
    export RUSTC="$(rustup which rustc)"
    export RUSTDOC="$(rustup which rustdoc)"
    "$(rustup which cargo)" test --locked --lib
)
if [[ ${1:-} == --installed ]]; then
    manifest=$(local_manifest)
    cdk-rsx verify "$manifest"
    out=$(mktemp -d "$PWD/target/smoke.XXXXXXXX")
    for test in recipient-guard sns-neurons sns-rewards exit-recovery; do
        cdk-rsx test --artifact "$manifest" --scenario "test/$test.mjs" --output "$out/$test.json"
    done
    echo "Local scenario receipts in $out"
fi
