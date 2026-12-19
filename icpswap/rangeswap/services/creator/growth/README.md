# Creator client for expanded registries

Use the [guarded creator client](../pricing/README.md) for new sessions. It checks display decimals against both ledgers and keeps overlapping prompts separate. The underlying client here assumes trusted scales and one uninterrupted approval at a time.

This opt-in headless J15/J16 adapter preserves the original client and its
test inputs. Use the same constructor options as the [original client](../README.md), adding the
reviewed generated Wire module for the exact registry associated with
`registryCall`.

```js
import {creatorClient} from './growth/client.mjs';

const creator = creatorClient({...options, registryWire});
const account = await creator.inspect();
if (account.capacity) {
  const page = await creator.historyPage({kind:'passcodes', limit:16});
  // Present page.items. Continue only on request if page.next is non-null.
}
```

The generated module is a trusted application input. A legacy
descriptor delegates to the original client with its 128 ordinary admissions,
256 total rows and two reserved withdrawal attempts. Both new queries enable
the indexed client. One method alone, a failed read, a missing caller review
or inconsistent reads stops review. Bind the descriptor to a verified
release and canister. Method detection alone cannot authenticate a canister.

## Review and settlement

- `inspect()` exposes `capacity` and `ownerReview` on V2. Capacity reports
  service-wide bounds and this owner's remaining ordinary admissions and
  protected withdrawal attempts. The registry returns zero ordinary
  admissions if it cannot allocate this owner a slot.
- `review()` brackets independent metadata, wallet and caller review queries
  with journal heights. A successful issuance review uses eight registry
  queries independent of history size. A change during those reads can
  require another review. The later approval compares the owner, rights,
  matching pair, pending state, funding, high request number, reserved
  attempts and operation terms. An unrelated change that preserves these
  terms need not invalidate the approval.
- A launch needs room for each remaining command and request numbers for a
  possible return and all protected attempts. A reserved withdrawal needs a
  fully settled wallet with no outstanding rights and the full available
  balance. Reconciliation of a pending receipt remains possible at the
  maximum request number. This does not guarantee success after four
  refusals, ledger unavailability or dust below the ledger fee.
- `confirm()` consumes a single frozen review. The caller supplies a durable
  atomic journal shared by sessions. New requests are inserted before final
  revalidation, discarded on a known pre-dispatch failure and retained on
  uncertain dispatch. Reconnect using `resume(id)`. A journal entry without a
  receipt can require operator investigation. The registry checks admission
  again because another action can still race the final client read.
- `historyPage({kind,after,limit})` is read-only and owner scoped. The
  default `operations` page uses an exclusive request ID and at most
  `1 + limit` queries. `passcodes` and `creations` use exclusive global tickets
  and one query per page. Page sizes range from 1 to 32. Pass the next cursor
  unchanged with the same filter. An exactly full last page can produce one
  empty follow-up page. Never convert IDs or tickets to JavaScript numbers.

## Local verification

From this directory use the locked Node 24 dependencies in the creator,
registry test and shared test directories. The verification plan binds the
reviewed registry manifests, candidate10 pool, fixture ledger and shared
source pins. It needs these local build outputs, the matching RSX 0.1.5 CLI,
`TLC_JAR` and `POCKET_IC_BIN`. Inspect the commands and generated clients
before running any changed dependency.

```sh
cdk-rsx proof doctor
cdk-rsx proof check --offline
```

The [local evidence](evidence.json) records the exact inputs and results.
The finite model has five reachability witnesses and six deliberate faults.
The installed exercises verify both legacy and expanded registries on
PocketIC against local fixtures. Their scope is limited to the pinned
images and selected traces. Production ledger interoperability, remote
query authentication, an audited journal, browser integration, and a
general proof of correspondence between model and implementation remain
outside this evidence.
