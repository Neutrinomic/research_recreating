# Rehearse a populated Multidex KEEP on PocketIC

Use this check to see whether a running simulation survives one upgrade with
the **same prepared Wasm**. The SDK runner installs the baseline, calls
`seed`, upgrades with retained Wasm memory and runs `verify` against the same
canister. All principals, trades, deposits, oracle reports and time advances
are local fixtures.

## Run

Start in `multidex/` with Node.js 24 or newer, `cdk-rsx` 0.1.5 matching
`Cargo.lock`, and `POCKET_IC_BIN` set to the absolute path of a compatible
local PocketIC executable. Install the pinned JavaScript dependencies once.
Use an existing completed build when the matching manifest and its outputs
are available. To prepare them from source, run

```sh
npm ci --ignore-scripts --prefix test
cdk-rsx build --locked
```

Use a fresh report path each time. For a build in another directory, change
`manifest` to point to its original receipt and leave all artifacts in place.

```sh
set -eu
manifest=artifacts/multidex.manifest.json
report="$(mktemp -d)/multidex-keep.json"
cdk-rsx upgrade preflight --baseline "$manifest" --candidate "$manifest"
cdk-rsx upgrade rehearse --baseline "$manifest" --candidate "$manifest" \
  --scenario test/upgrade.mjs --pocket-ic "$POCKET_IC_BIN" --output "$report"
node --input-type=module - "$report" <<'JS'
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const result = JSON.parse(readFileSync(process.argv[2], 'utf8'));
assert.equal(result.status, 'PASS');
assert.equal(result.stages.length, 1);
assert.equal(result.stages[0].verified, true);
console.log(result.stages[0].check);
console.log(process.argv[2]);
JS
```

Keep the report with the tested build. Check the stage's installed Wasm
hash and the exact scenario, build and PocketIC identities. A fresh-install
`cdk-rsx test` call executes only the setup half of this scenario. It cannot
establish upgrade recovery.

## Expected observations

| Before KEEP | After KEEP |
| --- | --- |
| Alice and Bo have distinct completed Takt grant handles. Bo has 100 simulated units in insurance. | The original owners can read their grants. Foreign reads, controller trading and early redemption fail. Bo can exit once after cooldown. |
| Bo has a resting ask and Alice a sealed bid. A fetch in epoch 2 has three of five required replies. | An old epoch callback and conflicting retries fail. Two fresh reports complete the saved fetch and settle a single SOL at 100. Alice pays 0.10 and Bo pays 0.05 in fees. |
| A prior ranked result is archived. The next round reuses Alice's request key and order ID with a new deadline. | The prior round cannot cancel the new order. At a later tick the expired order releases its hold without trading. |
| Cy has 7 confirmed simulated units and another 2 pending. | The old confirmation cannot collect the newer money. After separate claims and retries the wallet holds exactly 9 and the remaining reservation is zero. |

The controller manually resumes dispatch once during setup, pauses again
and drains both SDK callback counters before KEEP. The test compares
caller-visible state with both generated clients and checks new writes.
It ignores only current clock readings when comparing snapshots. It does
not directly observe the internal post-upgrade dispatch flag, inspect the
private Rechain log, test a rejected upgrade, or establish compatibility
with a different release. Pending oracle replies and deposits are local
application state. No external ledger or provider is involved.
