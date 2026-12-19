# Four-service market check with registry V6

Both [market](records/market.log) and [market_repeat](records/market_repeat.log)
passed in fresh, loopback-only PocketIC instances. The original
[driver](../../fees-v5/test/market.mjs) used `RANGESWAP_REGISTRY_DIR` to
select V6. Pool C14, fees V5, catalog V2 and the fixture ledger were unchanged.

An independent LP funded an empty pool and a trade used 20,000 input units.
The timed protocol claim debited 11 and delivered 9 after the ledger fee.
The catalog indexed one position and one fill. Repeated ingestion and
acknowledgement left the count at one and preserved the pool and receiver
balances.

The [first report](records/market.json) and [repeat](records/market_repeat.json)
match the [V5 reports](../../fees-v5/market/records/) byte for byte, including
235 submitted ticks each. The CLI reports identify the fees canister. The two
logs identify the registry peer separately. Only the V6 Wasm digest and the
output path changed in those logs.

From `rangeswap/`, verify the saved records or repeat both checks in fresh
temporary directories with the preinstalled tools and dependencies.

```sh
python3 -I -B services/registry-v6/market/verify.py --verify
python3 -I -B services/registry-v6/market/verify.py --run
```

The runner checks the local executables, SDK trees, driver sources, all four
manifests and their outputs before running. The original `--capture` creates
`records/` once. The harness preinstalls the pool before registry activation.
This exercise covers local integration and leaves upgrade behavior and live
network performance outside its scope.
