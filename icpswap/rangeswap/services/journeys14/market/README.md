# Local market with catalog V2

Two fresh PocketIC runs passed with Build 14, registry V5, catalog V2 and the V4 fee receiver. The separate [J19 suite](../fees/README.md) retains its catalog V1 market control. Its other scenarios do not require a catalog. Here the exact V2 catalog Wasm begins with `4b2b5ff7`. The control uses `ec2c1463`. Both versions used the identical [V4 market driver](../../fees-v4/test/market.mjs).

## What the installed test checked

Each run activated an empty pool through the registry. The catalog resolved the reversed token pair to the correct pool and creation number. A separate LP funded the pool and minted a position. A 20,000-unit trade earned 11 protocol units. The receiver's timer claimed 9 after the ledger fee. The ledger debit, wallet, receipt and audit agreed.

The catalog remained at zero positions until refreshed. The new snapshot found the LP's position and excluded the receiver from the owner's pool list. Ingesting a fill twice counted it once. Two acknowledgements left no pending item. The logged fill matched the pool, both catalog token balances remained zero and the receiver receipt, receiver balance and pool metadata stayed unchanged.

The four Wasm hashes and manifest hashes appear in [evidence.json](evidence.json). Peer installation checks the module hash through local canister status. The RSX reports name the installed receiver image. The verifier checks the exact build outputs, original scenario and imported helpers, and both transcripts. The two deterministic JSON reports have the same digest. The separate logs include their respective output paths.

This covers a single funded market and a deterministic local ICRC fixture. It does not exercise V2's new owner paging endpoint, migration, production load or a live network.

## Recheck and replay

From this directory, the offline check reads only the captured files and retained workspace artifacts. It needs Python 3.11 or later. The recorded manifests contain absolute paths.

```bash
python3 -I -B verify.py | cmp - evidence.json
```

For two new local installs, use the retained SDK, dependencies and binaries in this workspace. The following commands create a separate directory. Inspect the scenario and its imports before running them.

```bash
set -euo pipefail
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
export CARGO_NET_OFFLINE=true npm_config_offline=true
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
app=$(cd ../../.. && pwd -P)
export RANGESWAP_POOL_DIR="$app/target/candidate14"
export RANGESWAP_REGISTRY_DIR="$app/target/reg14-strict/final/build"
export RANGESWAP_CATALOG_DIR="$app/target/index/catalog-growth-v2/build"
printf '%s  %s\n' \
  aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727 "$(command -v cdk-rsx)" \
  9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4 "$POCKET_IC_BIN" \
  8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c "$(command -v node)" | sha256sum --check
python3 -I -B verify.py --inputs
mkdir -p target
out=$(mktemp -d "$PWD/target/replay.XXXXXXXX")
export TMPDIR="$out/tmp"
mkdir "$TMPDIR"
for case_name in first repeat; do
  cdk-rsx test --artifact ../../fees-v4/target/exact/build/fees.manifest.json \
    --scenario ../../fees-v4/test/market.mjs --pocket-ic "$POCKET_IC_BIN" \
    --output "$out/$case_name.json" >"$out/$case_name.log" 2>&1
done
python3 -I -B verify.py --run "$out"
```

The two replay logs include the new output paths, so the replay summary reports their new hashes.
