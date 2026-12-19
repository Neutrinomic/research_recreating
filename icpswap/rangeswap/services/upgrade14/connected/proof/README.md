# Keep a connected fill feed through C13 to C14

These are local design checks for [J20 and J21](../../../../../SPEC.md) alongside the [registered upgrade protocol](../../proof/README.md). Each check follows three immutable public fills in order. The first two have identical payloads. An exporter has to distinguish them by source and sequence.

## What blocks the upgrade

The [delivery model](ConnectedDelivery.tla) separates an explicit push, a transport acknowledgement, a peer commit and the producer's eventual business receipt. After transport acceptance, the producer may have zero outgoing frames while its pending flag remains true and the consumer has one incoming request. Later the consumer may have a committed row while the producer has no valid receipt. Either state blocks admission.

Before capture, require both sides idle with no pending result. The producer's confirmed count must equal the consumer count. Compare all those peer rows with the same numbered producer records. A producer may have more records. For example, both peers can agree through row 1 and retain rows 2 and 3 for a later explicit push. After KEEP, unchanged peer and generation identities, full source log, copied rows and acknowledgement position must match the capture before reopening.

An accepted message requires the configured origin, caller, peer, maintenance priority, request canister and matching operation. The model represents the operation by its first and final sequence. It checks a gap and a conflicting overlap. On a correct overlap only the unseen suffix is appended. The producer advances only for the expected peer and address with the exact ordered response. A malformed response at that address clears the attempt. A later push may obtain the original receipt without duplicating a fill. See [the consumer and settling code](../../../../src/activity/mod.rs), [batch rules](../../../../src/activity/batch.rs) and [transport](../../../../src/activity/transport.rs).

## Which evidence belongs to the catalog

The [projection model](ConnectedProjection.tla) checks one separately polled Catalog V2. Each import checks the active creation and source, the previously observed boundary and the still-current import cursor. An interrupted read can be retried. A delayed result after a newer import cannot add volume a second time. Volume here uses weights 1, 1 and 2. The [catalog reducer](../../../index/src/directory/mod.rs) keeps separate asset totals.

The exporter saves the complete source, sequence and payload before requesting acknowledgement. The acknowledged prefix cannot exceed the saved prefix, the imported count or the producer total. A repeat is harmless. The [catalog endpoint](../../../index/src/lib.rs) receives the sequence alone, so exact external persistence is an exporter assumption. Neither importing nor marking rows changes private transaction receipts, the producer's Reactor confirmations, 400 available atoms or the owner's 100 reserved atoms. A published ownership revision of 5 can lag live revisions 8 and 9. Hold an unexpected change to the standby during maintenance. After reopening a separate refresh can publish revision 9.

## Boundaries

- One immutable generation, one separately configured C13 consumer, one catalog, trusted fixture configuration and no reinstall under a reused principal. Activity status exposes whether a peer is configured and the consumer flag. The peer principal must come from the trusted configuration record. An idle observation assumes control over concurrent push, poll and refresh callers throughout maintenance.
- Delivery models one outstanding address and explicit requests of width one or two. The projection uses a single-record poll, one interrupted read and one late callback. A pending catalog read represents the operator's tracked work. The registered protocol supplies controller, shutdown, custody, registration and release checks. Its successful transition is abstracted here. The catalog and delivery models run separately.
- These safety checks exclude decoding, raw transport, authorization implementation, fee arithmetic, capacity, liveness and arbitrary host failure. They do not prove correspondence to installed Wasm.

## Reproduce locally

Inspect [the manifest](verification.toml), models and configurations first. From the connected directory use the pinned RSX CLI 0.1.5, Java 21 and local TLC 1.7.4 JAR. Keep outputs outside the proof directory.

~~~sh
set -euo pipefail
export CARGO_NET_OFFLINE=true
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
cdk-rsx proof doctor --design-only
out=$(mktemp -d "$PWD/target/review.XXXXXXXX")
cdk-rsx proof check --design-only --offline --out-dir "$out/checked"
~~~

The [combined result](../target/design-confirmed/report.json) requires two bounded safety checks, 20 positive scenarios and 24 deliberate faults. Each fault must violate its designated invariant. An initial projection attempt supplied a scalar in place of a malformed structured feed entry. The checked version constructs a structured entry with an incorrect payload.
