#!/usr/bin/env bash
# The ordinary SDK test harness owns PocketIC.
set -euo pipefail
tool=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
source "$tool/../local-build.sh"
prepare_session sale "$@"
out=$(mktemp -d "$PWD/target/local-sale.XXXXXXXX")
for f in harness.mjs chunks.mjs cert fixture launch.mjs ledgers.mjs node_modules;do
    ln -s "$PWD/test/$f" "$out/"
done
cp "$tool/public-sale.mjs" "$out/"
CIVIC_SALE_TERMINAL=1 cdk-rsx test --artifact "$manifest" --scenario "$out/public-sale.mjs" --output "$out/session.json"
