# Keeping enrolled pools current

A host can use [the operator helper](operator.mjs) to maintain the catalog's public LP snapshots and fill imports. The host chooses how often to run it. **Default mode only previews the work.** Production scheduling, signer custody and network transport are outside this helper. The local exercises use PocketIC.

## Set up one operator

1. Have the controller verify the managed pools, [register the sources and grant a named administrator](../../index/OPERATIONS.md). Keep a roster from the approved registry generations, including any retired pools still serving positions. Record each pool principal, original ordered ledger pair, fee tier and creation. Keep at most 128 entries per roster.
2. Bind the catalog and pool clients to the approved builds. Supply byte arrays for principals, positive bigints for the reviewed grant revision and creation, and a number for the tier in parts per million. The host authenticates replies and signs updates as the designated operator. Both transports take a target principal, method name and encoded request and return raw Wire reply bytes. Use the same trusted deployment throughout.
3. Preview work before enabling updates. Each call to `step()` visits **one** pool. It considers one ownership page and one public fill page, each up to eight rows. It never follows, enrolls, acknowledges, changes roles or touches funds.

```js
import {createCatalogSync} from './operator.mjs'

const options = {
  catalog, registry, operator, adminRevision,
  entries: [{id, ledger0, ledger1, tier, creation}],
  catalogWire, poolWire, query,
}
const preview = createCatalogSync(options)
const plan = await preview.step()
preview.stop()
```

For an approved local run, schedule a bounded turn. The host owns the schedule and can save the next index for a restart. Supply the same ordered roster on restart. If the roster changes, rebuild the worker using the new reviewed inputs and start at zero.

```js
const worker = createCatalogSync({...options, update, dispatch: true, start: 0})
async function runTurn() {
  const result = await worker.step()
  if (result) await persistObservation(result)
}
// Call runTurn from the host schedule, waiting for each turn to finish.
// On shutdown or a configuration change, call worker.stop().
```

Each valid turn advances the index even when its pool cannot respond. A slow peer cannot monopolize every visit. The default timeout is five seconds **per transport call**. Choose `timeoutMs` from 1 to 30,000. The host should also limit outstanding work and handle a cancelled or timed-out transfer of the request to the transport. Stopping cannot cancel an update the catalog has already received. Do not start overlapping turns. An empty or stopped worker returns `null`.

## Read the result

The response names the pool, visited index and next index. Interpret `refresh` and `ingest` independently. A clean visit still costs eight queries in the local test. A busy visit can take twenty queries and two updates. Delay later rounds and budget for both polls and updates. Revisiting a busy pool once a round needs a sufficiently quiet interval for long snapshots to publish.

| Result | Operator action |
|---|---|
| `idle` | No update was needed at the last observation. |
| `planned` | A page was needed in preview mode. Check the roster and grant before enabling dispatch. |
| `advanced` | Observe another page on a later visit. |
| `published` or `caught-up` | A read after the accepted request showed a current snapshot or fill prefix. Later pool activity can change it. |
| `missing` or `identity` | Have the controller check enrollment, creation and peer identities. Never substitute a replacement pool with the same pair. |
| `grant` | Check administrator membership and revision. Recreate the helper only after reviewing the new grant. |
| `full` | Review the source count and [fill budget](../../index/GROWTH.md). Acknowledging a row does not free storage. |
| `unavailable` or `refused` | Check peer health and changes to the pool. Reobserve during a later turn. |
| `uncertain` | Inspect the cursor, published revision and imported count. Never infer that a timed-out update failed or repeat it immediately. |
| `stopped` | The operator no longer dispatches new work. |

Readback is an observation. A concurrent caller can advance or restart work between the reply and the read. The helper checks the grant revision again before each update. An authority change after the final query must still be handled by the [catalog's own permit checks](../../index/src/operators.rs). Its current endpoints do not accept a client-supplied grant revision. Revoke and regrant before the request arrives can authorize it under the newer grant. The controller must keep untrusted callers out of that role.

The [bounded scheduling model](../../../verification/catalog_sync/README.md) checks two rounds and 11 deliberate failure cases. Run `node --test operator.test.mjs` locally for the [host tests](operator.test.mjs). The [installed test](test/installed.mjs) covers a real grant change between actions, incremental ownership, fill recovery and lost delivery of a successful import response. The original controller's saved export prefix remains unchanged.
