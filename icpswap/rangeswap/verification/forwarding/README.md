# Optional batch forwarding

The pool can send two, three or four consecutive redacted fills to the configured J20 consumer in one Reactor request. If four fills are waiting, a controller can submit one update and wait for one receipt. A trade can still commit while this receipt is outstanding. Submitting, accepting or retrying a notification never calls a ledger.

## Check the consumer first

Install or update the consumer first. Verify its image and query `activity_batch_limit()` on that configured consumer. It must return `4` before using `flush_activity_batch(limit)` on the pool. Check again if the peer changes code. This is an operator check. The pool makes no capability call and accepts no new peer. Sending a batch to an old reader can leave it blocked, preventing both further forwarding and a drained KEEP. Use `flush_activity()` whenever peer compatibility is unknown and for a single remaining fill.

Only a controller can request a batch. A limit from 2 through 4 sends up to that many oldest consecutive unconfirmed records and returns the number queued. The update returns zero for an invalid limit, fewer than two waiting records, a paused sender, an unconfigured sender, a consumer, or an occupied slot. Public singleton forwarding still uses the original method, payload and route. Both paths use the same pending address. Check the pool's `activity_status().confirmed` for progress. A zero outgoing count alone cannot establish that the consumer saved anything.

The new `rangeswap.fills.v1` route carries a starting sequence and a fixed array of two, three or four records. Its origin binds the pool, start and width. The receiver checks the whole range before appending, rejecting gaps, conflicting replays and invalid rows. It can reuse any matching prefix, so a replay can request a different width. Receipt bytes must exactly match a reconstruction of the original request from the immutable log. The start remains one beyond the last confirmed record and the existing pending slot stores the last sequence. Later fills cannot extend that range. Reactor authenticates the route, address and peer. A malformed business receipt retires the address without advancing the cursor, allowing a new request. An absent receipt keeps the address occupied. Ordinary KEEP still requires drained Reactor work.

## Checks

The [model](proof/Forwarding.tla) explored 695 distinct states with a five-fill log, including adjacent equal fills. It reached five witnesses covering early ACK, a new fill arriving during delivery, replay, mixed widths and completion. Deliberate faults admitted an ACK, a partial write on rejection, a short receipt, a long receipt or changed contents. All five violated the invariant. The model assumes authenticated ordered delivery and atomic turns. It proves no delivery deadline or equivalence to the Rust implementation.

The [native tests](../../src/activity/transport/tests.rs) exercise actual Reactor queues, lost ACKs, exact retries, forged origins, invalid payloads, duplicate and overlapping ranges, appends in flight and shared use of the pending slot. The [four-fill scenario](../../test/forwarding-batch.mjs) checks that the controller is required, a pause prevents dispatch, acceptance alone leaves the cursor unchanged, and 96 ordered consumer records match the original fills. It checks balances and inventory against a no-forwarding control. The [singleton scenario](../../test/forwarding.mjs) is unchanged.

## Reproduce locally

Follow the [pool setup](../../README.md#run-the-local-pool) for the pinned tools, Java, TLC, test dependencies, ledger fixture and PocketIC. Run from the pool project and use new output paths.

```sh
(cd verification/forwarding && cdk-rsx proof doctor --design-only && cdk-rsx proof check --design-only --out-dir ../../target/forwarding-proof)
cargo test --locked --offline --lib activity::
cdk-rsx build --offline --locked --features local-fixtures --generated-dir services --source-file target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm --out-dir target/forwarding
image=target/forwarding/rangeswap.manifest.json
cdk-rsx verify "$image"
for name in forwarding forwarding-batch; do
  cdk-rsx test --artifact "$image" --scenario "test/$name.mjs" --output "target/$name.json" || exit 1
done
```

For the optional [mixed-version check](mixed.mjs), set `SINGLETON_WASM` to an absolute, verified pre-batch fixture image and `SINGLETON_SHA256` to its expected digest. The runner resolves PocketIC relative to the scenario, so stage it alongside the pinned test dependencies. On systems where PocketIC requires additional libraries, set `POCKET_IC_LIBRARY_PATH` to their directory.

```sh
export SINGLETON_WASM SINGLETON_SHA256
scratch=$(mktemp -d target/mixed.XXXXXX)
cp verification/forwarding/mixed.mjs "$scratch/"
ln -s "$PWD/test/node_modules" "$scratch/node_modules"
cdk-rsx test --artifact "$image" --scenario "$scratch/mixed.mjs" --output target/mixed.json
```

## Local comparison

Two matched runs used the same staged Wasm on PocketIC 16.1.0, with the run order reversed for the second pair. Four traders each submitted one trade per wave. Both paths checked 96 fills, including 64 warmup fills and 32 measured fills. Each measured sample covers eight waves. Cycle counts are the deltas of the local management canister reports, divided by 32. The extra forwarding cost is pool plus consumer less the control pool's 12,329,116 cycles per trade. It fell by 74.84% in both pairs.

| Delivery | Pool cycles per trade | Consumer cycles per trade | Extra cycles per trade | Four-fill drain p50 in ms, runs 1 / 2 | p95 in ms, runs 1 / 2 |
|---|---:|---:|---:|---:|---:|
| Singletons | 97,132,098 | 53,795,103 | 138,598,085 | 111.0 / 100.7 | 119.5 / 118.2 |
| Four together | 33,696,903 | 13,500,577 | 34,868,363 | 27.5 / 26.8 | 30.1 / 31.0 |

Drain times cover the local caller through the final receipt after a wave, including polling. They exclude fill time and any delay waiting to form a batch. This scenario gives no public-network latency or throughput guarantee. A low-volume operator can continue forwarding singletons.

The staged image was `3a5620af144404bb1d2cd93630fc54dcf671ed0dfc2a8ccde7980053aed510dc`. Its generated Wire schema retained the constructor, 62 type definitions and 76 prior methods. The mixed test confirmed singleton delivery in both directions against `8adf47d0f09466cf9303fc0f0c08e3e5d8a881cb5dea92f28c3e303cf85f48fb` using fresh local installs. The activity owner memory source was identical. These tests did not perform a KEEP upgrade.
