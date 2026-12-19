#!/usr/bin/env bash
# Run only on an offline host with the saved manifests and cached test dependencies.
set -euo pipefail
cd "$(dirname "$0")"
export CARGO_NET_OFFLINE=true npm_config_offline=true
unset NODE_OPTIONS NODE_PATH
printf '%s  %s\n' \
  aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727 "$(command -v cdk-rsx)" \
  8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c "$(command -v node)" \
  9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4 "$HOME/.local/bin/pocket-ic" \
  | sha256sum --strict --check --quiet
sha256sum --strict --check --quiet fixtures.sha256 v5.sha256
if [[ ! -e node_modules ]]; then ln -s ../test/node_modules node_modules; fi
[[ node_modules -ef ../test/node_modules ]]
mkdir -p ../target
out=$(mktemp -d ../target/growth-XXXXXXXX)
printf 'Local evidence in %s\n' "$out"
measure() {
  local name="v$1-$2"
  if ! node run.mjs "$1" "$2" "$(basename "$out")" > "$out/$name.log" 2>&1; then
    tail -n 25 "$out/$name.log" >&2
    return 1
  fi
  printf 'Passed %s\n' "$name"
}
measure 4 a
measure 4 profile
measure 5 a
measure 5 b
measure 4 b
measure 5 profile
python3 -I -B check.py "$out" > "$out/results.json"
python3 -I -B controls.py "$out"
cdk-rsx profile view "$out/v5-profile/sync32.json.gz" \
  --baseline "$out/v4-profile/sync32.json.gz" --tab compare --output "$out/compare.html"
printf 'Verified %s/results.json\n' "$out"
