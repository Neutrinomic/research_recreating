# J12 controller discovery of V5 generations

The [RSX proof plan](proof/verification.toml) checks a single read-only discovery attempt before a controller chooses whether to run the [separate sync worker](../catalog_sync/README.md). Discovery produces a proposed set. It has no operation to register a pool, grant access, send an update or schedule work.

## What makes a generation eligible

[The roster model](proof/Roster.tla) reads the pinned registry's `growth_capacity().records` before scanning and again after the last catalog lookup. It queries `pools(phase, after, limit)` for active (3), retiring (4) and retired (5) generations. The creation cursor starts at zero in each phase, advances to the last returned creation without adding one, and must increase strictly within the phase. Both pool principals and creations must be globally unique. Rows in the wrong phase, an oversized page, excess generations, stale cursors or a changed registry revision invalidate the attempt. A full page always requires another query, even at capacity.

The catalog query is `metadata(pool_id)`. The immutable identity compares the pool, registry, creation, creator, ordered ledger principals, tier and spacing. A stale retirement flag is acceptable. A conflicting identity or unavailable query invalidates the entire attempt. Only an explicit absent result is classified as missing.

| Catalog observation | Controller outcome |
| --- | --- |
| Exact match, reviewed identity and matching registry entry hash | Include this generation in the proposed set |
| Exact match, approval absent, stale or tied to a different hash | Keep out of the proposed set |
| Missing active generation | Request controller review even if approval already exists |
| Missing retiring or retired generation | Direct the owner to portfolio recovery for that generation |
| Inconsistent response or failed scan | Return no plan and require a fresh scan |

The six representative rows use two rows per page. Pool 10 replaces retired pool 13 on the same pair. Both survive in the proposal despite a stale display for 13. Pools 11 and 12 are reviewed but missing. Pool 15 is enrolled but unapproved. Pool 14 exercises a missing retired generation. The model varies each immutable identity field separately for both catalog conflicts and stale approvals. A restart is terminal and exposes no partial plan. The proposal is a set, leaving scheduling order to the worker.

## Exact count and cursor limits

[The window model](proof/Window.tla) enumerates a prior total of 0 through 128 with every current phase count through the first combined overflow. It uses width 32 and a finite ordered stand-in for the largest creation key. A valid phase of size `n` takes `1 + floor(n / 32)` queries, including an empty probe for exact multiples. Four full pages and an empty probe accept 128. A 129th row forces refusal. Three phases together require at most seven page queries because the sum of the three floors cannot exceed four. With two revision queries and up to 128 metadata lookups this gives at most 137 queries for this plan on a valid scan.

## Reproduce locally

From the repository root with cdk-rsx-cli 0.1.5, Java 21, Python 3 and the reviewed TLC 1.7.4 jar already installed, run the following. Substitute the local jar path if needed.

```sh
cd rangeswap/verification/catalog_roster
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
printf '%s  %s\n' 936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88 "$TLC_JAR" | sha256sum --check
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --offline
```

The `Never*` predicates are deliberate reachability checks. TLC must find counterexamples to them. Each `bad-*` control weakens a specific rule and must violate the named safety invariant.

- Roster controls cover repeated IDs and creations, bad ordering, capacity, wrong registry, conflicting metadata, stale display handling, reviewed but absent generations, unreviewed enrollment, mismatched approval identity or hash, historical classification, pair deduplication, skipped probes, revision drift and unauthorized writes.
- Window controls accept one excess generation, refuse one too early or omit the required empty probe.

## Local results

The final offline run reached all 13 witnesses and detected all 19 injected faults, each by violation of the expected invariant. TLC found 321 distinct roster states and 24,684 distinct window states. The 24 inputs recorded in `target/final/report.json` matched the current proof directory. This local report has SHA-256 `cd2ea247bead61f349f2438a375bc58359d303d2bbae7788a455172075d32bce`. The output directory is ignored. A rerun can have a different report digest because the commands include local paths.

The earlier pre-implementation run in `target/design` covered 307 states, nine witnesses and 15 controls. Its inputs are preserved locally under `target/original/proof`. The intermediate `target/complete` run corresponds to `target/expanded/proof`. Use the final run for the current model, which also tests approved generations that are absent from the catalog.

## Limits

Queries use trusted pinned services, complete ordered pages and a registry record counter that advances on every relevant change without wrapping. An early short page from a dishonest or incomplete source can hide rows. The model compares the approved digest to a registry entry. Catalog metadata carries no release digest and discovery cannot attest live Wasm. Catalog reads lack a shared atomic snapshot with the registry. Changes after observation are possible and the worker must separately check current authority. These bounded design checks establish neither transport authenticity, timeout behavior, full-width arithmetic nor correspondence to deployed code.
