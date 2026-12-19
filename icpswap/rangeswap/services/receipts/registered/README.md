# Registered markets with local DFINITY ledgers

These three tests use PocketIC, the unseeded [pool](../../../target/candidate11/rangeswap.manifest.json) and the [strict registry](../../../target/reg11-strict/release/build/registry.manifest.json). The registry creates the market through the original paid entitlement and verifies its controller pair and installed module. The fee for creating the market uses a local test ledger. The two trading ledgers in the first two scenarios are the pinned [DFINITY releases](../../../test/official/release.mjs) dated 9 March and 2 February 2026. All modules run locally.

| Scenario | Checks |
|---|---|
| [Official tokens](target/official.json) | Replaying creation returns the same receipt. Both vaults start empty. A maker stages 2,999, deposits 2,996 after fees and opens a one-sided range. The trader stages and pulls tokens, withdraws to a subaccount and receives a partial swap and refund. Receipt checks include archived transfers and a stopped ledger. An unrelated receipt leaves 198 atoms held. |
| [Certified recovery](target/receipts.json) | The same market exercise runs before recovery. The wallet verifies the local tip, archive and transfer, saves a checkpoint and recovers after interruption. Archived block 5 credits 100 atoms once. Replay has no effect. All 22 deliberate error cases were rejected. |
| [Funding route](target/route.json) | One DFINITY token and the fixture token share a registered pool. A staged 98 atoms and an allowance pull of 100 yield 198 in the vault. The client handles a lost admission response without retry. A separate 70-atom withdrawal remains reserved. |

The tests use the same reviewed inputs as the [isolated ledger exercises](../build11/README.md) and [funding client](../../standard-review/README.md). [Preparation](../../../tools/registered_ledgers.py) checks their digests and creates the local scenarios with the installed registry. It refuses to overwrite a different file. The [binding checker](verify.mjs) compares the original artifacts, scenarios, ledger checksums and logged outcomes. These local hashes detect changed evidence when compared with a trusted copy. They provide no independent network attestation.

## Recheck locally

From the RangeSwap application directory review the scripts, generated Wire modules and installed dependencies first. The previously downloaded ledger assets must be present in `target/official`. Use the pinned CLI, Node 24, locked local dependencies and the local PocketIC executable.

```sh
set -eu
d=services/receipts/registered
python3 -I -B tools/registered_ledgers.py
node "$d/verify.mjs" | cmp - "$d/bindings.json"
out=$(mktemp -d "$d/target/repeat.XXXXXXXX")
for test in official receipts route
do
  image=target/candidate11/rangeswap
  if [ "$test" = route ]
  then image=target/reg11-strict/release/build/registry
  fi
  cdk-rsx test --artifact "$image.manifest.json" --scenario "$d/$test.mjs" \
    --pocket-ic "$POCKET_IC_BIN" --output "$out/$test.json" >"$out/$test.log" 2>&1
done
```

The [recorded inputs and results](bindings.json) are pinned to this test run. New runs have independent paths, timings and logs. They do not measure throughput under load or establish behavior on other networks. Host authentication, checkpoint durability and unresolved ledger outcomes still need operational controls.
