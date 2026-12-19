#!/usr/bin/env bash
# Fresh, disposable offline PocketIC run. No rebuild or dependency installation.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/../../.."
old="$PWD/services/journeys13/returns"
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
export POCKET_IC_BIN="${POCKET_IC_BIN:-$HOME/.local/bin/pocket-ic}"
export POCKET_IC_LIBRARY_PATH="${POCKET_IC_LIBRARY_PATH:-/run/current-system/sw/lib}"
export RANGESWAP_RECOVERY_OFFICIAL=1 CARGO_NET_OFFLINE=true npm_config_offline=true
test -x "$POCKET_IC_BIN"
test -d test/node_modules/@dfinity/pic
test -d services/registry/test/node_modules/@icp-sdk/core
printf '%s  %s\n' \
  aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727 "$(command -v cdk-rsx)" \
  9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4 "$POCKET_IC_BIN" | sha256sum --check
sha256sum --check --quiet "$here/pins.sha256"
sha256sum --check --quiet "$old/inputs.sha256"
pool=target/candidate14/rangeswap.manifest.json
registry=target/reg14-strict/final/build/registry.manifest.json
mkdir -p "$here/target"
out=$(mktemp -d "$here/target/run.XXXXXXXX")
echo "Reports in $out"
export TMPDIR="$out/tmp"
mkdir "$TMPDIR"
# The recorded pool build path now holds the historical predecessor.
# Validate the archived source bytes and the original CLI verification log.
(
  cd services/owner-activity
  python3 -I -B verify_archive.py --archive-only --logs target/build-a663kpx2 > "$out/pool.archive.json"
  cmp archive.json "$out/pool.archive.json"
)
cdk-rsx verify "$registry" | tee "$out/registry.verify.json"
ln -s "$PWD/test/node_modules" "$out/node_modules"
ln -s "$PWD/test/chunked.mjs" "$out/chunked.mjs"
ln -s "$PWD/test/official" "$out/official"
ln -s "$old/activation.mjs" "$out/rehearse.mjs"
for name in recovery consent-recovery; do
  cp "test/$name.mjs" "$out/$name.mjs"
  cmp "test/$name.mjs" "$out/$name.mjs"
done
printf "export {seed, args} from '../../replacement.mjs'\n" >"$out/replacement.mjs"
run_scenario() {
  cdk-rsx test --artifact "$1" --scenario "$2" --output "$out/$3.json" 2>&1 | tee "$out/$3.log"
}
run_scenario "$pool" "$out/recovery.mjs" recovery
run_scenario "$pool" "$out/consent-recovery.mjs" consent
run_scenario "$pool" test/retirement.mjs retirement
run_scenario "$pool" test/wallet/recovery.scenario.mjs wallet
run_scenario "$registry" "$out/replacement.mjs" replacement
python3 -I -B "$here/verify.py" --check "$out" | cmp - "$here/evidence.json"
echo 'Verified all five return scenarios against the prior two runs.'
