# Inspect retained pool history

[The optional manifest](manifest.mjs) provides an authenticated list of selected [continuity copies](../README.md). It starts empty even when the vault contains encrypted history. A controller chooses which trusted receipts to enroll. The reader never scans object names. A listing shows metadata. An inspection rereads and verifies the selected history.

## Access and storage

Configure one fixed group of 1–64 pool sources. Each uses the existing continuity configuration, including a trusted principal, image, network key and private vault. The manifest uses its own encrypted object namespace and can share the adapter. Keep the latest manifest digest in an independent trusted operator store with rollback protection.

The host supplies two capabilities.

- `authorize(permission, sources)` authenticates the current operator and checks access to **every configured pool** for `read`, `enroll` or `retire`. It returns the authenticated Principal or rejects. Never derive it from a supplied account name or request body. The rehearsal calls each pool's controller-guarded query with the same PocketIC sender. Anonymous callers and operators controlling just one of two pools cannot list the group.
- `head.read()` returns the trusted current digest synchronously. Return `null` only for an intentionally empty manifest. Throw on storage failure. `head.compareAndSwap(expected, next)` synchronously publishes a digest only when the expected value still matches. It must return a Boolean. The rehearsal uses a process-local head. A deployed host must enforce durable publication and authority at its own commit boundary. Separate IC queries cannot make remote policy changes atomic with that local commit.

Every update writes a new encrypted manifest, checks its bytes, rechecks authority and publishes the digest conditionally. If the publication fails, the previous head remains authoritative. An unreachable encrypted candidate can remain. Earlier versions and history pages are preserved. A manifest is capped at 2 MiB. Operators should provision capacity for future versions before reaching that bound.

## Inspect without changing history

The following example assumes a trusted operator session with configured `pools`, `vault`, `head` and `authorize`. Use the pool's canonical principal text and its exact numeric Rechain record count as the revision.

```js
import {manifest} from './manifest.mjs';

const index = manifest({pools, vault, head, authorize});
const provenance = await index.version();
const first = await index.list({limit: 16});
const next = first.next && await index.list({limit: 16, cursor: first.next});
const allForPool = await index.list({pool, includeRetired: true});
const checked = await index.inspect(pool, revision);
const preview = await index.planRetention(pool, revision);
```

- `version()` reports the manifest and continuity format versions, Rechain format, manifest generation and each configured pool's Wasm and network-key digests. This off-chain reader has no canister cycle balance.
- `list()` returns up to 32 entries in enrollment order, with an optional pool filter. Keep the same filters and cursor until the next cursor is null. Restart if the manifest changed. No receipt, certificate or action body is returned.
- `inspect(pool, revision)` also works for a retired entry. A missing page, changed proof or failed authorization produces an error. A successful result describes a verified historical copy. It gives no authority to restore a live Store.

## Enroll and retain

Call `index.enroll(pool, trustedReceipt, {hold: true})` to enroll a protected copy. Omitting `hold` makes it eligible for later review. The receipt must be the one independently retained at capture. An unsealed or unrelated copy fails verification. Subsequent revisions must strictly extend the same pool's last enrolled chain. Repeating an identical enrollment rechecks its evidence. A different receipt or hold flag at that revision is refused. This adapter cannot remove a hold.

`planRetention` performs a read-only check. Its result identifies the exact pool, revision, copy, manifest generation, successor and decision. The newest active revision of each pool and held revisions are protected. A superseded copy requires a newly verified extension to a retained successor. There is no wildcard, bulk clear or object deletion command.

**Logical retirement is disabled by default.** The disposable [rehearsal](retention.mjs) explicitly enables `allowLocalRetirement`. After reviewing the preview, the same authorized operator must provide the exact text `RETIRE <pool> <revision> <token>` as a separate argument to `retire(preview, confirmation)`. A stale, replayed or edited plan fails. Retirement changes default listing visibility only. The copy remains verifiable with its original receipt and through `inspect`.

## Repeat the checks

Use the [parent prerequisites](../README.md), review this module and [proof plan](proof/verification.toml), and set `POOL_MANIFEST` to the absolute verified image manifest. From `rangeswap/services/backup` run

```sh
set -eu
mkdir -p target
run=$(mktemp -d "$PWD/target/operator.XXXXXXXX")
(
  cd operator
  cdk-rsx proof doctor --design-only
  cdk-rsx proof check --design-only --out-dir "$run/design"
)
cdk-rsx verify "$POOL_MANIFEST"
cdk-rsx test --artifact "$POOL_MANIFEST" --scenario operator/retention.mjs --output "$run/installed.json"
```

The [model](proof/Retention.tla) explored 870 states with two pools, four verified copies, one fixed hold and a single pending confirmation. It reached denial, stale-plan rejection and retirement, and detected the three deliberate authorization, generation and protection faults. The [expanded8 rehearsal](../target/operator8.json) exercised both installed pools, revoked the caller between write and publication, simulated losing a publication race and checked every prior encrypted object after one logical retirement. It used temporary keys and a newly allocated disposable directory. This is bounded local evidence. It does not establish production key custody, universal implementation correspondence or full recovery.
