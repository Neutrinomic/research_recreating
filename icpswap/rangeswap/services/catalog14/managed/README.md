# Catalog KEEP with 128 paid pool generations

The [installed KEEP report](accepted/report.json) passed against V1 `ec2c1463` and V2 `4b2b5ff7`. Both generated clients read all 128 entries. A limit-one scan traversed 127 empty pages before reaching the sole match. The owner closed the LP in retired creation 267 and received 2,997 and 2,996 atoms. Replay paid nothing. The [functional receipt](result.json) includes the four image hashes, the fixture ledger and six altered-evidence checks.

This local PocketIC test uses an installed registry V5, 128 unseeded C14 pools, a separate catalog and 128 local ICRC test ledgers. Every activation pays the registry through public methods. The final pool uses the same ledgers as the first pool at a different fee tier. The actors, balances and ledger receipts are local test data.

The [fixture](fixture.mjs) adapts the activation and signed exit from the [portfolio scenario](../../portfolio/test/holdings.mjs). That scenario pins older images and closes the last position in its initial installation. Here the owner stays invested while the catalog upgrades. The installed checks use the existing [discovery](../../index/discovery.mjs) and [portfolio](../../portfolio/reader.mjs) readers without modifying them.

## What KEEP must preserve

* V1 admits and refreshes the first 64 entries. Registrations 65 and 128 fail even though the original pools confirm the signed owner's positions. V1 retains explicit follows, a hidden LP, a checked removal and a delegated operator.
* A refreshed LP row is staged behind an older published revision. Two actual swaps have reached the catalog. Only one export has been acknowledged. After KEEP both generated clients must read every original display, grant, fill, aggregate and position at the preserved revision before any new writes. The operator resumes the partial refresh. A new swap, repeated ingestion and acknowledgments check the exact sequence and totals.
* The original client registers pool 65. The new one fills the remaining slots. Both clients read the full 128-key list and the same 128 explicit follows. Public listing pages stay capped at 64. The new owner cursor advances by keys examined, including 127 consecutive empty pages at limit one. Tests also cover an absent key as a cursor, invalid principals, invalid limits and a terminal page.
* Alice and Bob own positions in separate pools. Hiding or following changes their displayed lists. A removed row can reappear when a newer published revision proves ownership. A full follow list is distinct from a portfolio of funded positions.
* The registry retires the last generation. The original pool still confirms the LP while the active cache hint is stale. An independent portfolio scan must find Alice's four positions, including one hidden and one retired. The signed close uses the original pool and a retry must leave both token receipts paid once. Checked removal then suppresses the obsolete position until refresh discards it. The other owner's list and the explicit follows stay intact.

The catalog is a display aid. The test assumes fixed membership while traversing each paginated result and checks stable snapshots at each comparison. It covers sparse and full visibility over all 128 generations, without filling all 10,000 position slots per pool or all fill storage. The controller's acknowledgement simulates a saved export. The [run log](accepted/run.log) records a catalog-only cycle decrease of 21,553,196,649 between the initial service query and the final one. The 63.345-second wall time includes local setup, activation and the full test. Neither figure estimates production capacity.

## Reproduce locally

Review [keep.mjs](keep.mjs), [fixture.mjs](fixture.mjs), their imported helpers and [verify.py](verify.py). Use the pinned local CLI 0.1.5, cached Node 24 dependencies, local PocketIC binary and its matching library path. The local `node_modules` link points to the existing catalog test packages. No dependency installation or network connection is required.

From this directory, check the archived KEEP evidence and six deliberately altered records in memory.

```sh
sha256sum --check inputs.sha256 evidence.sha256
python3 -I -B verify.py | cmp - result.json
```

For a fresh local rehearsal, keep the same prepared images. All fixture paths are resolved relative to this directory.

```bash
set -euo pipefail
export CARGO_NET_OFFLINE=true npm_config_offline=true
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
mkdir -p target
run=$(mktemp -d "$PWD/target/local.XXXXXXXX")
index=$(realpath ../../../target/index)
cdk-rsx upgrade rehearse \
  --baseline "$index/catalog-growth-v1/build/catalog.manifest.json" \
  --candidate "$index/catalog-growth-v2/build/catalog.manifest.json" \
  --scenario "$PWD/keep.mjs" --output "$run/report.json" 2>&1 | tee "$run/run.log"
python3 -I -B verify.py "$run" | cmp - result.json
```
