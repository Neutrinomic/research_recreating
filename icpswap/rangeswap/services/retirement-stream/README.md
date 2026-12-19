# Stream a retired pool's book

Use [reviewChunk](stream.mjs) when an operator needs totals across the entire original pool. The [existing refund reader](../refunds/README.md) retains individual owner and request detail for wallet assistance. Its default 8,192-page scan covers 131,072 entries. This additional reader can continue through the larger inventory without keeping an object for every request. Neither reader authorizes clearance.

**A completed review establishes local book consistency only.** An uncertain withdrawal remains reserved even when the ledger has delivered it. Keep the original pool reachable for disputed claims, staged transfers and late funds. The reader never submits a transfer, changes controller rights, clears an entry or wakes a worker.

## Start and resume

1. Obtain the original creation from the trusted registry. Confirm retirement, creator, ordered ledger IDs, tier, tick spacing and approved image. Independently confirm the pool's current controller list and installed image. This reader starts after that membership check. It never follows a market key to a replacement canister.
2. Build the scope below with canonical principal text. Pin `revision` to the current `operator_health.records` and `version` to the IC canister version. Both and the creation ID are BigInt values. Use the SHA-256 digests of the verified Wasm and trusted network root key as lowercase hex. The installed scenarios use unseeded pools.
3. Give this review its own random 32-byte key. Store it separately in protected operator custody. Supply only the matching scoped client and a checkpoint returned by a successful chunk. One writer should atomically replace its previous checkpoint after each successful pause. Keep the previous copy if the process stops mid-read. The API accepts a byte array and performs no file I/O.
4. On a missed read, retry the same sealed checkpoint. Repeating a checkpoint re-reads the same suffix and never adds its totals twice. Discard all progress on change of caller, controller list, deployment, version, revision or identity. Obtain fresh trusted pins before restarting. A changed image requires a separate compatibility review. A failed authentication, missing key or incompatible runtime also requires a fresh scan.
5. Keep the report private. Re-read after any change. Treat an incomplete or rejected review as unknown. Even an empty report returns `canClear: false`.

```js
import {reviewChunk} from './stream.mjs';

const scope = {
  pool, registry, creation, creator, ledgers, tier, spacing,
  controller, controllers, network, wasm, revision, version,
};
const result = await reviewChunk(scope, client, {
  key, checkpoint: priorCheckpoint ?? null, maxPages: 256,
});
if (result.state === 'paused') {
  await privateStore.replaceAtomically(result.checkpoint);
} else {
  // Display the result only as a review of this specific local book.
  displayOperatorReport(result);
}
```

The [PocketIC adapter](scenario.mjs) shows the required interface. Bind `client.canisterId`, `principal`, `network` and `wasm` to the expected pool, authenticated controller and deployment. The trusted adapter must provide fresh, attributed observations and transport timeouts.

- `query(method,...args)` returns `{pool, value}` with the original pool text and the matching generated Wire reply. The service checks adapter identity around each call. Every private page also checks controller authority inside the canister.
- `status()` returns `{pool, running, wasm, version, controllers}` from management `canister_status`. This read uses management update transport. Compare both the complete controller set and image at both ends of each chunk.
- A chunk reads 1–4,096 data pages, defaults to 256 and stops earlier at completion. In addition it checks management twice, reads health, limits, metadata and terms twice and checks the end of the retired inventory once on completion. The version fence intentionally rejects changes from other work, even when the book itself has stayed still. A continuously changing pool may need repeated scans. There is no cross-query atomicity or unconditional progress guarantee.
- Checkpoints use Node's V8 serialization inside an authenticated AES-256-GCM envelope, an independent random nonce and a format-specific domain. Keep the runtime and reader version fixed. A checkpoint cannot be reassigned to a new scope. Replaying a valid earlier prefix of the same quiet snapshot is allowed. Checkpoints are bounded at 4 MiB. No key or owner list appears in the final report.

## What the totals mean

The [accounting code](book.mjs) requires exact page geometry and cursors. It retains one running record per owner, one set of distinct order IDs, the last increasing position ID and fixed-size counters. It checks every request in strictly increasing owner order, allowing ID gaps. The final owner ID must equal the recorded high water mark. Every open funding count and outgoing gross must exhaust that owner's corresponding hold exactly. It rejects missing rows, repeated IDs, mismatched totals, unexpected receipt shapes and stale pages.

For each ledger separately, the unseeded market must satisfy

```text
confirmed funding net − confirmed payout gross
    = market inventory + available credit + reserved payouts
```

- Net funding uses the paid gross less its recorded ledger fee. Gross paid includes the fee. Historical refusals and dust events show the sums of past amounts in atoms. They are never added to current credit.
- Available credit already includes fee-sized dust. Protocol claims and recorded LP income already belong to market inventory. The reader checks their combined coverage. Recorded income omits future realization of uncollected growth. An open position cannot be valued fully from this projection.
- Open legs are grouped by asset, direction and state. Funding holds remain separate from outgoing reservations. The reader reconstructs the health buckets, counts and amounts. It compares an ordered SHA-256 digest of pending rows with the independent `open_obligations` index, including original physical cursor, owner, request, decision, leg amounts, fees, states and paid blocks. A blocked Takt projection maps back to sent. A disputed block is omitted by the independent projection. This check neither certifies ordinary queries nor proves global ledger receipt uniqueness.
- A separate version-bound scan visits every physical return page, including empty pages with continuations. The report separates paired gross, foreign counts and disputes. It does not sum unrelated foreign assets. Unregistered staging balances and fresh late deposits stay unobserved, even when this journal is empty. Follow the [owner recovery procedure](../refunds/README.md) for individual claims.

## Evidence

| Check | Result and scope |
|---|---|
| [Design first](target/design/report.json) | TLC explored 84 states and reached seven witnesses. Seven faults exposed stale resume, a truncated tail, a released hold, double-counted dust, an ignored index, ignored totals and unauthorized clearance. |
| [Generated stream](target/checked/scale.log) | 4,096 owners, 1,075,536 operation rows and 10,000 live positions. All 1,089,632 items across 68,102 inventory pages, including a resume at offset 1,089,616 and a final 16-row page. One independent obligations page and five return pages followed. |
| [Installed candidate10](target/checked/candidate10.json) | The earlier reader and this reader matched on four owners, 20 operations, a live position and order, a released withdrawal, dust and an ambiguous transfer. |
| [Installed candidate11](target/checked/candidate11.json) | The indexed book held 81 positions and 100 requests across 12 inventory pages. Both readers agreed. The operator saw 200 gross reserved, then paid once after the owner reconciled. A separate 77-atom staging return remained unresolved. |
| [Units](target/checked/units.log) and [full plan](target/checked/report.json) | Ten unit checks cover tampered checkpoints, lost reads, identity and version drift, exact full-page tails, incomplete or divergent projections and financial classification. |

The full-size run uses generated decoded DTOs and a 38 MiB reported V8 heap limit. It measures the local reader only. The reported largest heap sample is periodic and excludes external memory and process overhead. The independently maximized dimensions need not form a reachable economic history. The PocketIC exercises use actual local Wasm and fixture ledgers. The registry principal is simulated for these two pool installations. The installed checks use prebuilt images as custom commands. The finite model abstracts one owner, one ledger and two pages. Universal implementation correspondence remains unresolved.

## Reproduce locally

Review [the plan](proof/verification.toml), [fault model](proof/RetirementStream.tla), [support file pins](proof/dependencies.sha256), [tests](stream.test.mjs), [generator](fixture.mjs), [scale runner](scale.mjs), [installed scenario](scenario.mjs) and imported scripts before execution. Use CDK RSX 0.1.5, Java 21, TLA+ 1.7.4, Node 24 and PocketIC 16.1.0. Have both candidate manifests, matching prepared images, generated clients and fixture ledger in the pinned locations. Install the existing parent test and refund dependencies from their respective lockfiles with lifecycle scripts disabled. Set absolute `TLC_JAR` and `POCKET_IC_BIN` paths. From this folder run

```sh
set -eu
mkdir -p target/tmp
export TMPDIR="$PWD/target/tmp"
run=$(mktemp -d "$PWD/target/run.XXXXXXXX")
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$run/design"
sha256sum --check proof/dependencies.sha256
cdk-rsx verify ../../target/candidate10/rangeswap.manifest.json
cdk-rsx verify ../../target/candidate11/rangeswap.manifest.json
npm ci --ignore-scripts --no-audit --no-fund
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$run/checked"
```
