# Verify the catalog locally

Use this directory to reproduce the [128-generation catalog checks](../../CATALOG14.md). The Rust application is [services/index](../index/README.md). [Wallet listing](wallet/README.md) and [operator upkeep](sync/README.md) are separate host helpers. Neither the application nor the helpers include an automatic enrollment service.

## Check the retained evidence

In this prepared workspace use the pinned CLI, Rust toolchains and cached dependencies. Inspect [the checks](recheck.sh), [report reader](verify.py), [negative controls](controls.py) and the scripts they call. The checks read the local reports, compare digests, run the native tests and repeat the Z3 calculation. They do not start a canister or contact a network.

```sh
cd rangeswap/services/catalog14
export PATH="$HOME/.nix-profile/bin:/run/current-system/sw/bin:$PATH"
export CARGO_NET_OFFLINE=true npm_config_offline=true
bash recheck.sh
```

The [read-only roster](roster/README.md) compares current registry generations with a controller-reviewed list. The [full preview](round/target/current/run.log) checked 137 queries before the upgrade and 136 after the managed transition, then 1,024 queries across one full worker rotation. The updated registry had one retired generation. With all 128 sources current, none of the 256 page checks requested work. A separate scan with one changed approval digest excluded exactly that generation.

The [aggregate result](evidence.json) separates model checks, supplied test commands, fresh installations, identical-image KEEP, populated V1 to V2 transitions and pressure fixtures. Model sizes describe separate state spaces. Each plan retains its own assumptions. Its `implementation` field remains `unresolved`. Sixteen deliberately altered test records failed the aggregate checks. The digests bind this copy of the reports to their tested inputs. The receipts depend on the local paths under `target` and are not portable attestations.

## Rehearse in PocketIC

Use a fresh output directory and keep the saved receipts. The ordinary [RSX plan](../index/proof/verification.toml) checks the source in place. The approved V5 registry and build 14 pool are used for registration, discovery and consent checks. The directly configured fixture comes from the earlier local-only pool under `target/expanded8`. That fixture cannot establish release behavior for registry activation. The [managed test](managed/README.md) uses actual registry activation and the fixed build 14 pool. The [full roster test](round/installed.mjs) repeats it with a read-only scan of the registry, comparison against the enrolled catalog and a full operator preview.

```sh
# Start in rangeswap/services/catalog14 after reviewing scripts and peer pins.
set -euo pipefail
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
export CARGO_NET_OFFLINE=true npm_config_offline=true
run=$(mktemp -d "$PWD/target/local.XXXXXXXX")
app=$(realpath ../..)
export RANGESWAP_POOL_DIR="$app/target/candidate14"
export RANGESWAP_REGISTRY_DIR="$app/target/reg14-strict/final/build"
export RANGESWAP_FIXTURE_POOL_DIR="$app/target/expanded8"
export CARGO_TARGET_DIR="$run/cargo"
cd ../index
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --offline --out-dir "$run/design"
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$run/application"
```

For the actual [upgrade image](../../target/index/catalog-growth-v2/build/catalog.manifest.json), the [strict runner](installed.sh) checks the release pins and repeats all eight installed cases plus the [Reactor test](../journeys13/catalog/reactor.mjs). It deliberately requires a fresh directory. Never remove the existing evidence to make space. Use the retained artifacts with an unused path to repeat a single transition.

```sh
# Continue from services/index.
before="$app/target/index/catalog-growth-v1/build/catalog.manifest.json"
after="$app/target/index/catalog-growth-v2/build/catalog.manifest.json"
cdk-rsx verify "$before"
cdk-rsx verify "$after"
cdk-rsx upgrade preflight --baseline "$before" --candidate "$after"
cdk-rsx upgrade rehearse --baseline "$before" --candidate "$after" \
  --scenario ../catalog14/round/installed.mjs --pocket-ic "$POCKET_IC_BIN" \
  --output "$run/round.json"
```

Other local procedures cover [interface compatibility](archive/README.md), [ownership continuity](continuity/README.md), [an operator grant change](sync/test/README.md), [registry changes](roster/test/README.md), [fill growth](storage/README.md), [combined storage pressure](pressure/README.md) and [cost measurement](profile/README.md). The [candidate pool comparison](../owner-activity/README.md) explains why the historical pool's archived source snapshot and its recorded verification result must be used together. The V5 registry is covered in the [registered upgrade report](../../REGISTRY14.md).

## Build provenance

[build.py](build.py) produced the upgrade and the fill-only fixture. [build_pressure.py](build_pressure.py) produced a third disposable pressure image. The builders operate in a prepared local workspace with fresh output paths, separate source trees and empty Cargo build directories. They temporarily exchange isolated build directories with the retained compiler cache to preserve the compiler path. Run them exclusively in a disposable copy with the same original paths. They restore the original cache identities on exit and recheck the predecessor or successor. They refuse to overwrite the archived builds in this workspace.

Of the three images produced by the builders, only the strict release omits the population hooks. No population endpoint appears in the application source. The rapid population helpers are only for disposable tests. They do not measure throughput. Inspection of actual grants, payment reconciliation, independent review, rollover plans, storage and cycle monitoring and disaster recovery remain open before any real-fund use.
