#!/usr/bin/env bash
# Build the exchange and include the exact Takt graph and TLA+ inputs.
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$(dirname "$(rustup which rustc)"):$PATH"
export RUSTC="$(rustup which rustc)" RUSTDOC="$(rustup which rustdoc)"
out=${1:-artifacts/guard}
flow=src/workflows/settlement
cdk-rsx build --locked --out-dir "$out" \
  --source-file "$flow/settlement.takt.json" \
  --source-file "$flow/SettlementOps.tla" \
  --source-file "$flow/SettlementSafety.tla" \
  --source-file "$flow/SettlementSafety.cfg"
cdk-rsx verify "$out/exchange.manifest.json"
