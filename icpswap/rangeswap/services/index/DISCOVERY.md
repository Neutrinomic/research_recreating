# Recover positions directly

When a transfer finishes before the next controller refresh, the previous owner can still appear in the catalog. An LP can now [read the registry and pool directly](discovery.mjs). No update, controller permission or catalog registration is required. The existing catalog state, interfaces, roles, preferences and pending work remain unchanged.

## Configure once per trusted deployment

Supply the registry principal as a byte array and the matching generated Wire modules from verified builds. The catalog and its Wire module are optional. A transport receives a canister principal byte array, method name and encoded request and must return the raw reply bytes. Accept queries only, authenticate the intended principal, enforce a response deadline, and surface transport failures. These are client reads and carry no independent proof of certification or current installed code. Use trusted query verification and display balances as observations. The pool rechecks all financial or ownership decisions.

```js
import {createDiscovery} from './discovery.mjs';

const reader = createDiscovery({
  registry, registryWire, poolWire, catalog, catalogWire, query
});
const pair = {a: ledgerA, b: ledgerB, tier: 3000};
const latest = await reader.lookup(pair);
const first = await reader.holdings(pair, owner, {limit: 4});
if (first?.next) {
  const second = await reader.holdings(pair, owner, {cursor: first.next});
}
```

All principal inputs use Uint8Array. IDs and revisions are bigint. Keep the same reader instance for a cursor chain. Clear results and restart on account, deployment or target changes. Cursor objects cannot be copied or serialized.

## Find a missing holding

* Use `lookup({a,b,tier})` for the registry's latest entry in either direction. A retired entry can be the latest until a replacement is active. The response includes the registry identity, phase, market, active liquidity and revision. A null result means the trusted registry reported no match. A failed read is an error. Never treat a failure as an empty portfolio or invitation to create a pool.
* Use `holdings({creation}, owner)` to read a specific generation even after the same pair and fee point at a new pool. A pair selector also works and always resolves the latest entry. Request 1–8 positions per page. Each returned detail has the requested owner and ID. The client checks the registry entry and the pool's record number on both sides of the read. A changed revision or generation rejects the page. Restart from the beginning and discard the earlier pages.
* If the pair is unknown, scan `ownerPools(owner, {phase, cursor, limit})` with `active`, `retiring` and `retired` separately. The default phase is active. Each call checks 1–4 registry entries and returns only those with a confirmed first position. Continue until `next` is null, including after an empty result page. Pass each discovered creation to `holdings`. Separate pools and pages have independent observations. Repeat a scan after lifecycle changes. Explicit recovery includes holdings hidden from the normal catalog.
* `recovery` means the registry is retiring or has retired the pool. Preserve access to the original ID. Check the current pool policy, caller, signed amounts, order locks and wallet before any exit. `recovery` never grants permission. Legacy registries without `pool_by_creation` are queried through their phase pages for an exact match.
* `cacheStatus` reports `aligned`, `missing`, `stale`, `unavailable` or `omitted`. The catalog cannot pick a peer or assert ownership. Alignment compares identity, lifecycle and known snapshot revision at observation time. The optional hint has a 1.5 second default deadline, configurable through `hintTimeoutMs`. Direct pool and registry requests retain the transport's own deadlines. A stale, offline or hidden catalog never causes a write.

The [tests](test/discovery.test.mjs) challenge forged hints, timeouts, mismatched identities and cross-account cursors. The [PocketIC exercise](test/discovery.mjs) uses a deployed registry, two pools activated in succession, two ICRC ledger fixtures and an intentionally stale catalog. No public network deployment is involved.
