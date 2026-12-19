# Discover pools for catalog maintenance

[The roster reader](reader.mjs) queries only the pinned V5 registry and catalog. It needs no signer, grants or update transport. The host must authenticate replies, verify the generated Wire bindings and retain the approvals it reviewed. Never turn discovery results into automatic approvals.

```js
import {createCatalogRoster} from './reader.mjs'
import {createCatalogSync} from '../sync/operator.mjs'

const roster = createCatalogRoster({registry, catalog, registryWire,
  catalogWire, query, approved, timeoutMs: 5000})
const result = await roster.scan({signal})
const preview = createCatalogSync({registry, catalog, catalogWire, poolWire,
  operator, adminRevision, query, entries: result.entries})
```

Pass principals as `Uint8Array`. The query transport takes a target principal, method name and encoded request, and returns raw reply bytes. Supply up to 128 reviewed V5 entries in `approved`. Each needs `id`, `creation` (bigint), `creator`, ordered `ledger0` and `ledger1`, `tier`, `spacing` and the 32-byte `hash`. An optional `registry` field binds a saved approval to its origin. The reader copies the approvals on construction. Create a new reader after a fresh review.

| Result | Meaning |
|---|---|
| `entries` | Approved, enrolled and matched on every immutable source field. Only this list goes to the [sync preview](../sync/README.md). |
| `review` | Missing active entries requiring manual controller review. |
| `recovery` | Missing retiring or retired generations. Use [direct portfolio recovery](../../portfolio/README.md). |
| `unapproved` | No matching approval, including a new creation or changed release hash. These rows can also appear in `review` or `recovery`. |

The scan visits active, retiring and retired phases in creation order within each phase. A stale retirement display does not exclude a matching enrolled predecessor. A replacement needs its own approval. `examined` counts generations. `records` is the registry revision checked before the first page and again after all metadata queries. That check does not freeze catalog state or guarantee later permissions.

A scan makes at most 137 queries. The timeout is per query, from 1 to 30,000 milliseconds. The optional abort signal stops further requests. Every error discards the whole result. Start again on `changed`. Investigate `identity`, `invalid` or `setup` before retrying. Rebuild the preview from reviewed inputs when the roster changes.

Run `node --test reader.test.mjs` here. See the [bounded design](../../../verification/catalog_roster/README.md), [installed replacement test](test/README.md) and [128-generation preview](../round/installed.mjs).
