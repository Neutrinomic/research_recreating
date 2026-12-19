# Catalog continuity on a registered pool

This local PocketIC rehearsal upgrades the populated V1 catalog to V2 with
KEEP. It uses the original catalog client on both sides, the V2 client after
the upgrade, a V5 registry and two independent activations of the unseeded
C14 pool. The ICRC ledgers are local fixtures.

## What the clients check

* **Ownership.** Two funded positions are published under Alice. After one
  transfers to Bob, V1 stages the changed first position. Both clients
  still see the complete older snapshot after KEEP. A delegated operator
  uses the original client to resume at position 2. A final empty page
  publishes the new revision. A second scan swaps the owners mid-scan and
  must restart at position 1. Every published position is checked against
  its pool for owner, liquidity, bounds, principal, income and order state.
* **Visibility and consent.** Bob's hidden setting, a watcher's explicit pin
  and Alice's unsuccessful removal cooldown survive. ICRC-21 previews agree
  for the two generated clients without changing any of those preferences.
  Once the cooldown expires, the pool confirms that Alice still owns a
  position. The empty watcher can remove its pin. The controller's grant
  journal survives, a revoked operator remains blocked and the retained
  operator can refresh and ingest until the controller revokes that grant.
* **Fills.** Three trades include a partial fill and both directions. At
  handoff the first fill is acknowledged, the second awaits acknowledgement
  and the third is still on the pool. Repeated polls, out-of-order attempts
  and repeated acknowledgements preserve exact input, output and fee totals.
  Both clients see the catalog limit change from 3,064,384 to 5,161,536.
  The pool's private transaction archive, balances and independent activity
  status remain unchanged through the catalog reads and acknowledgements.
* **Replacement.** The registry retires the original pool and activates the
  same pair and fee tier under a new creation. The catalog refuses the
  replacement until a refresh observes retirement. The original client
  registers the successor and still reads both retired positions and all
  three fill receipts. V2 one-row owner pages agree with the V1 lists,
  including an empty filtered page with a continuation.

The test observes catalog acknowledgements locally. It does not involve an
external export destination, live accounts or a production network.

## Reproduce

From this directory, verify the retained report without starting PocketIC.

```sh
python3 -I -B run.py | cmp evidence.json -
```

For a fresh campaign choose an unused label.

```sh
python3 -I -B run.py replay --run
python3 -I -B run.py replay
```

The runner checks the pinned CLI, Node, PocketIC, installed dependencies,
manifests, Wasm, generated clients and imported helpers. It uses existing
local dependencies. Raw CLI reports and logs are under `target/<label>/`.
