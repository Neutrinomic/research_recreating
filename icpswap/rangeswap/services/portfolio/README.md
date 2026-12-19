# Finding positions outside the catalog

Use the [portfolio reader](reader.mjs) when an LP does not know which pool holds a position. It checks all active, retiring and retired pools in one V4 registry. A private catalog preference can hide a holding from ordinary browsing. This explicit recovery scan includes it. No transaction, signing credential or controller access is required.

The [local exercise](target/checked/portfolio.log) paid for 128 activations across 128 ledger principals. The 64-entry catalog knew about only two of the owner’s four pools. The initial scan read 32 active pages. It continued through 28 empty pages with more entries to read.

| Registry ordinal | Creation | Catalog | Wallet after retirement |
| ---: | ---: | --- | --- |
| 1 | 10 | Aligned | Active |
| 64 | 139 | Aligned | Active |
| 65 | 141 | Missing | Active |
| 128 | 267 | Missing | Retired, available for recovery |

A [real retirement between page requests](test/portfolio.mjs) advanced registry records from 666 to 668. The wallet rejected the interrupted scan. A fresh scan found the four holdings. A second owner had none. The [exit test](test/holdings.mjs) looked up creation 267 again, checked the position and fee terms, then used the original pool for the signed close. The ledger receipts paid 2,997 and 2,996 atoms respectively. Resubmission returned the existing result and the balances stayed unchanged.

## Wallet integration

Configure the [query transport and generated Wire interfaces](../index/DISCOVERY.md) with the intended registry principal and verified peers. Supply deadlines for the transport. Create one reader per wallet view. The catalog is optional. Only the registry can select the pool. Use the same signed-in owner and deployment throughout.

```js
import {createPortfolio} from './reader.mjs';
import {createDiscovery} from '../index/discovery.mjs';

const settings = {registry, registryWire, poolWire, query};
const portfolio = createPortfolio(settings);
const direct = createDiscovery(settings);
const view = await portfolio.scan(owner, {
  onProgress({phase, examined}) { showProgress(phase, examined); }
});
for (const row of view.rows) {
  showPool(row.entry.id, row.entry.creation, row.phase, row.first);
}
```

- A row identifies one pool and its first position. Use `direct.holdings({creation}, owner)` to read all position details, following `next` on the same reader. Confirm owner, pool, position, order locks, amounts, price, recipient and fee terms again before signing.
- Calling `portfolio.scan` cancels the previous scan on that reader. Call `portfolio.cancel()` on logout or a deployment change and clear prior results. A cancelled request can still finish at the transport layer. Its results cannot be published by the reader.
- Show a progress count during the scan. Show an empty portfolio only on a successful return with zero rows. For `changed` discard incomplete results and try again. For `incomplete` retry missing reads or open the known creation directly. For `registry` check the configured V4 registry. A `cancelled` result belongs to a superseded request.
- Two matching registry Rechain counts protect the membership scan. Unrelated registry writes may force a retry. Trades and transfers happen on separate pools. Each pool supplies its own observed revision. This does not give a single certified time for all balances. The catalog capacity stays at 64. Scanning 128 pools is a recovery operation with many queries.

## Recheck locally

The [proof plan](proof/verification.toml) checks 100 finite states, five witnesses, four deliberate faults, dependency hashes, five client tests and a PocketIC installation. The [report](target/checked/report.json) records the inputs. A [fresh repeat](target/repeat/report.json) produced the same [observations](target/result.json), including the exact retirement and two ledger payouts. The finite model assumes fixed position ownership during its abstract scan. It cannot certify fresh remote responses or universal implementation correctness.

Review the plan, scripts and pinned helpers before running. From this directory use CLI 0.1.5, cached Node 24 dependencies, local `TLC_JAR` and `POCKET_IC_BIN` and the matching library path.

```sh
set -euo pipefail
export CARGO_NET_OFFLINE=true npm_config_offline=true
export RANGESWAP_POOL_DIR="$(realpath ../../target/candidate13)"
export RANGESWAP_REGISTRY_DIR="$(realpath ../../target/reg13-strict/final/build)"
python3 -I -B recheck.py | cmp - target/result.json
cdk-rsx proof doctor
run="$(mktemp -d "$PWD/target/local.XXXXXXXX")"
cdk-rsx proof check --offline --out-dir "$run/checked"
python3 -I -B recheck.py "$run/checked" | cmp - target/result.json
```
