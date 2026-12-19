#!/usr/bin/env bash
# No network or wallet configuration is read from dfx, icp or the exchange.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p .cache
work=$(mktemp -d "$PWD/.cache/run.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
node pin.mjs > "$work/release.json"
diff -u release.json "$work/release.json"
didc check .cache/ledger.did
didc bind --target js .cache/ledger.did > "$work/ledger.mjs"
cp .cache/ic-icrc1-ledger.wasm.gz acceptance.mjs "$work/"
cp ../multidex/test/package{,-lock}.json "$work/"
npm ci --prefix "$work" --ignore-scripts --no-audit --no-fund >&2
pic=${POCKET_IC_BIN:-$(command -v pocket-ic)}
"$pic" --version | grep -E '^pocket-ic-server 16\.1\.0$' >&2
# PocketIcServer changes its executable mode. Give it a disposable local copy.
cp "$pic" "$work/node_modules/@dfinity/pic/pocket-ic"
(cd "$work"; node acceptance.mjs > observed.json)
diff -u results.json "$work/observed.json"
cat "$work/observed.json"
