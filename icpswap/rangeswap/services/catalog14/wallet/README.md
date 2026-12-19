# Display the pools listed for an account

For a wallet display, use **`listing(owner, {signal})`** with the expanded catalog's generated Wire module. Give it a trusted catalog principal and a query-only transport. All principal inputs and outputs are `Uint8Array`. The library needs no signer, ledger or runtime package.

```js
import {createCatalogReader} from './reader.mjs'

const reader = createCatalogReader({catalog, catalogWire, query, currentOwner})
const view = await reader.listing(currentOwner(), {signal})
showListedPools(view.owner, view.pools, view.guidance)
```

The host supplies `query(canisterBytes, methodName, requestBytes)` returning raw Wire reply bytes. Authenticate the deployment and responses. The optional synchronous `currentOwner()` must return the selected account's bytes. Call `reader.invalidate()` on account, network or deployment changes. Clear previous results and construct a new reader for a new deployment.

`listing()` calls `get_user_pools(owner)` once. It binds the request to the selected owner and checks the session again after decoding. The reply contains only visible keys, so this path omits `examined` and `pages`. In the [local profile](../profile/README.md#instructions-per-journey) with a sparse list across 128 registered pools, the full query used 561,536 instructions. Traversing two pages used 980,759 before any final check.

Use `ownerPools(owner, {limit: 64, signal})` when you need physical counts or a cross-check. It verifies the owner on each page and advances by the last physical key even on empty pages. The returned `examined` and `pages` count physical entries and pages. Page sizes are 1–64. The final list must match a separate full query exactly. Matching reads cannot guarantee an atomic snapshot.

Both paths reject malformed, duplicate or unordered keys and more than 128 pools. Rust principals sort by length first and then by bytes. Neither method falls back to the other on failure.

A follow can show a pool with no position. Hiding a pool can conceal a real position. Keep [registry and direct pool recovery](../../index/DISCOVERY.md) available even for empty results. Never use these hints to authorize a trade, transfer, exit or route.

On `CatalogReadError`, display its message and discard the scan. Restart on `changed` or `session`, check inputs and bindings on `input`, `setup`, `invalid` or `refused`, and retry or use the registry on `offline` or `timeout`. Each call has a five-second default deadline, configurable with `timeoutMs` from 1 to 30,000. Pass an AbortSignal to cancel a scan. Cancellation discards late replies and cannot stop a transport that has already started.

## Local checks

From this directory use Node 24, stable Rust and the cached crate pinned by the catalog. The full RSX check also needs the original build receipts, reviewed sibling fixtures, TLC and PocketIC. Review scripts and install the pinned fixture dependencies offline with lifecycle scripts disabled.

```sh
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
npm ci --offline --ignore-scripts --no-audit --no-fund
sha256sum --check proof/dependencies.sha256
node --test reader.test.mjs wire.test.mjs
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir target/rerun
```

The installed test uses a local populated catalog upgrade. Only the test fixture changes preferences. The reader can call only the two listing queries.
