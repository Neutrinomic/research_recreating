# Reproduce the local pool comparison

The experiment installs a clean source build of the ICPSwap pool and one verified RSX pool on the same disposable PocketIC instance. It uses no shell scripts or prebuilt Wasm from the upstream repositories. The original source and reviewed dependencies were checked out under a temporary directory. No tracked changes were present.

## Frozen inputs

Use the following directory names under a fresh temporary parent. Resolve and review the exact trees before compiling. Both the package names and the source path are significant.

| Directory | Source revision |
|---|---|
| `icpswap-v3-service` | [ICPSwap V3](https://github.com/ICPSwap-Labs/icpswap-v3-service/tree/5975bb2b3467c08d3e6efff057cc0582ca0342f8) |
| `base` | [motoko-base](https://github.com/dfinity/motoko-base/tree/6f49e5f877742b79e97ef1b6f226a7f905ba795c) |
| `commons` | [ic-commons-v2](https://github.com/ICPSwap-Labs/ic-commons-v2/tree/bd5b5dd76a201d61d15f5359d9d417cd5c93ff4a) |
| `token` | [icpswap-token-adapter](https://github.com/ICPSwap-Labs/icpswap-token-adapter/tree/e20d7d73e7c11a0949e1a041d0b3c7bab0836c44) |
| `sha224` | [motoko-sha224](https://github.com/flyq/motoko-sha224/tree/82e0aa1a77a8c0a2f98332b59ffc242d820e62cb) |

The Linux x86-64 archive from [Motoko 0.14.14](https://github.com/caffeinelabs/motoko/releases/tag/0.14.14) had SHA-256 `797891af532933e3ad9fa08426f8f82155c910807dc2e9c804de2a371beb4da7`. The extracted compiler had SHA-256 `ce415725cd269ce5d34badb7e0444ce0b3794746b7e357c2e1840eaf16a267fc`. Run from the temporary parent using relative paths.

```sh
set -eu
printf '%s  %s\n' ce415725cd269ce5d34badb7e0444ce0b3794746b7e357c2e1840eaf16a267fc compiler-0.14/moc | sha256sum --check
./compiler-0.14/moc --package base base/src --package commons commons/src \
  --package token-adapter token/src --package sha224 sha224/src \
  -c --idl icpswap-v3-service/src/SwapPool.mo -o relative.wasm
printf '%s  %s\n' c61e9f04a352c0fe355ed6a0c0892733acb10c0fe0bbe0400fc1c98276f09440 relative.wasm | sha256sum --check
export ICPSWAP_POOL_WASM="$PWD/relative.wasm"
```

The compiler warned about possible traps in the original code. These observations describe the exercised paths only. Changing to an absolute source path produced a different digest. The final six runs all use the relative build.

## Workload and checks

Use the [normal pool prerequisites](../README.md#run-the-local-pool) with the locked fixture ledger, Node 24, RSX 0.1.5 and PocketIC 16.1. Run from the RangeSwap application with the environment above and fresh output paths. The original evidence is retained in [paired-comparison.json](paired-comparison.json).

```sh
set -eu
export COMPARISON_TRADES=32
image=target/candidate8/rangeswap.manifest.json
cdk-rsx verify "$image"
for i in 1 2 3; do
  cdk-rsx test --artifact "$image" --scenario test/compare.mjs \
    --output "target/repeat-$i.json" >"target/repeat-$i.log" 2>&1
done
```

The [scenario](../test/compare.mjs) verifies installed hashes and gives both pools fresh ICRC-2 ledgers, transfer fees of 2 atoms, 3,000 ppm, tick spacing 60 and price 1. Both mint one range from −60 through 60 exclusive with desired amounts 3,000 each and receive 1,001,550 liquidity. The fixture vault's pre-existing surplus is identical. Both pools then get 6,000 atoms of additional unused balance per token. Each trade inputs 100 atoms and the direction alternates. The first pool to trade switches every two trades. Outside the measured swaps, both receive allowances. The caller waits for output delivery before proceeding to another wallet swap.

Mint cost is the pool balance delta after both deposits and a 12-tick drain through mint and a further 12 ticks. A route's pool cycle cost is the difference of the two management status samples divided by 32. The final management `canister_status` sample also reports `memory_size` and `idle_cycles_burned_per_day`. The latter is a simulator estimate at that footprint. No indexer fleet, cycle-price conversion or observed daily burn is included. Times are local, subject to host contention and differences in receipt polling. Repeating on another compiler, host or subnet may produce different results.

To regenerate the packaged measurements from the recorded environment, run `python3 -I -B tools/summarize_comparison.py`. The [validator](../tools/summarize_comparison.py) expects the `pair-base8-{1,2,3}` and `pair-current8-{1,2,3}` report/log pairs in `target`, along with the exact `expanded6` and `candidate8` artifacts. It checks matching scenario and Wasm hashes, simulator identity, successful assertions, paired outputs and the unit cost calculation.
## Build 9

The [build 9 comparison](paired-build9.json) reuses the candidate 8 sample set and adds three paired runs on candidate 9. Use the same reviewed upstream build, prerequisites and trade count, with `target/candidate9/rangeswap.manifest.json` in the loop. Use distinct report names. For the historical data, [the checker](../tools/review_costs.py) reads the recorded `pair-current8` and `pair-current9` runs. It also checks the [separate seeded workload](build9-workload.json) and complete build 9 instruction profile.

```sh
python3 -I -B tools/review_costs.py
cdk-rsx profile view target/profile-9-complete/summary.json \
  --baseline target/profile-8-full/summary.json --tab compare \
  --output target/repeated-profile-comparison.html
```

The [chart](comparison9.html) compares median pool charges and daily idle estimates. The [profile](../target/compare-profile9.html) separates replicated executions from queries. The [results](../NEON-REVIEW.md#measured-cost) explain the two additional reads on wallet-funded trades and how the optional four-fill activity forwarding cost was measured. The paired test checks pool deltas. Only the forwarding experiment combines pool and receiver charges. None of these figures is an end-to-end mainnet price.
