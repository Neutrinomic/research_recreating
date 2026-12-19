# J19 fee receiver for 32 registry routes

The [checked local successor](evidence.json) restores discovery through the full 32-entry registry page. It keeps all 27 public Wire methods, root and owner layouts, permissions, route identity rules and the 32-key lifetime bound. Build 13 and registry V4 need no changes.

| Local image | Wasm SHA-256 |
| --- | --- |
| [Supported predecessor](../../target/fees/joined9/build/fees.manifest.json) | `19b93cba998d545ad3f333e05961a5b584bcaf479b99e0ae55faa84b46a1b2a0` |
| [Corrected receiver](target/exact/build/fees.manifest.json) | `41c243152ac67b4da1dbc063aac441070b16f8a8b2a59f2c652969d9bc6e2cf7` |
| Pool | `b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711` |
| Registry | `c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4` |

## What changes for an operator

The [original pressure run](../journeys13/fees/target/capacity3.log) activated 33 paid pools in local PocketIC. Rows 1 through 18 synced. Every count from 19 through 33 returned code 4, kept 18 routes and blocked conversion. Retiring down to 18 restored discovery. Those counts describe this fixture. Principal widths also affect decoding.

A 19-entry reply occupied only 1,921 bytes. The pinned 64-bit Wire decoder required 136,056 bytes of traversal allowance, exceeding its 128 KiB allowance. With four 29-byte principals in each row, a full page required 231,872 bytes. [The fix](src/peers.rs) raises only the registry `pools` response allowance to 256 KiB. The transport limit stays 16 KiB, the node limit stays 8,192 and all other calls retain 128 KiB. The [native test](src/peers/page_limits.rs) checks the exact decode threshold and one byte less across 3,960 page combinations.

The [populated upgrade](target/checked/upgrade_capacity.log) and [independent repeat](target/early-keep.log) began with 18 saved routes, a failed 19-row refresh and paused dispatch with zero pending callbacks. KEEP reopened dispatch and preserved the failed snapshot, controller-visible audit and original binding. The old client retried the same 19 rows successfully. The new client synced 32, refused the 33rd with code 7 and restored all 32 after the extra pool retired. A [separate payment upgrade](target/checked/upgrade_payment.json) recovered an unresolved ledger transfer once. The receiver uses its existing identity lookup extension in that fixture. [End-to-end settlement](test/settlement.mjs) verifies explicit ICRC-3 block evidence for two lost replies.

The [fresh test](test/capacity.mjs) verifies each count through 32. After overflow it checks disabled conversion, unchanged routes and last success, then checks retirement and refresh. Neither pressure exercise claims or swaps across all 32 pools. The tests cancel before claims to isolate discovery. [Market](test/market.mjs), [operations](test/operations.mjs) and [retired-route exit](test/overflow.mjs) exercise those paths separately.

## Operating boundary

Registry V4 can retain 128 candidate or historical pools. The receiver has 32 lifetime identities, including disabled, retired and previously bound routes. Consult `route_capacity` before assigning a new pool. A rejected snapshot leaves prior routes readable for exits. Treat those routes as historical when `ready` is false. Retiring an unimported extra pool can restore discovery. Retiring an already imported identity does not free its slot. A larger table or key reclamation needs separate design and migration. The two registry reads assume a stable listing during refresh. Concurrent listing changes, all schedule combinations, non-fixture production ledgers and live operating costs remain unverified.

## Offline evidence

The [registered plan](proof/verification.toml) passed [31 checks](target/checked/report.json), including 13 installed cases, 23 native tests and six finite models with 27 witnesses and seven expected counterexamples. [RegistryPages](proof/RegistryPages.tla) makes the per-entry decoding bounds explicit and detects the old budget and a missing tail check. [RouteBudget](proof/RouteBudget.tla) checks atomic import and retained exits in a reduced identity domain. The assumptions and finite state spaces do not prove universal agreement with the implementation.

Run from this directory. The first command verifies both source archives, paired build outputs, exact preflight, manifests, deployed hashes on the local replicas, fixture pins, old and new boundary results, payment recovery and the proof reports. The second runs altered-evidence controls in memory. Both use local files only.

```sh
python3 -I -B recheck.py
python3 -I -B test_evidence.py
```

The supported predecessor was built at the original service path. An ordinary sibling build failed the compiler policy comparison. The exact local successor used a temporary exchange at that path and the matching Cargo target path, preserving both original directories. [Build-time verification](target/exact/verified.log) and [preflight](target/exact/preflight.log) succeeded before restoration. The original source tree and cache were restored. The current registry rehearsal helper has also changed since the old build. A standalone live-path `cdk-rsx verify` can therefore report source drift. [Archive verification](verify_archive.py) compares both archived source sets, compiler and memory policies, generated interfaces and local successor sources. No SDK compatibility override was used.

For a fresh local repeat use the same installed CLI, Rust toolchain, Node dependencies, TLC 1.7.4 and PocketIC. Set `TLC_JAR`, `POCKET_IC_BIN` and the local library path. This reuses the exact manifests and leaves the retained evidence intact. Run only on a host with the reviewed cached dependencies. No service is deployed outside PocketIC.

```sh
set -euo pipefail
export CARGO_NET_OFFLINE=true npm_config_offline=true
export RANGESWAP_POOL_DIR="$(realpath ../../target/candidate13)"
export RANGESWAP_REGISTRY_DIR="$(realpath ../../target/reg13-strict/final/build)"
export RANGESWAP_CATALOG_DIR="$(realpath ../../target/index/catalog-growth-v1/build)"
export CARGO_TARGET_DIR="$PWD/target/cargo"
python3 -I -B recheck.py
cdk-rsx proof doctor
run="$(mktemp -d "$PWD/target/repeat.XXXXXXXX")"
cdk-rsx proof check --offline --tlc-jar "$TLC_JAR" --pocket-ic "$POCKET_IC_BIN" --out-dir "$run/checked"
python3 -I -B recheck.py --run "$run/checked"
```
