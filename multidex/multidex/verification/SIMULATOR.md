# Simulator verification

This run covers the local play-money canister in `multidex/src`. A controller
supplies simulated prices and identity attestations. No real assets move,
and no external ledger, bridge, price provider or production network
participates. These results do not qualify the separately designed DEX for
custody, settlement, launch or production upgrades.

## Results on 2026-12-19

| Check | Result | Observation |
|---|---|---|
| Locked offline build and `cdk-rsx verify` | Passed | The compiler policy and prepared Wasm matched the receipt. All 61 frozen input files matched the workspace originals. |
| Native Rust | Passed | 82 tests, zero failures, zero ignored and zero filtered out. |
| [Open and ranked trading](../test/rehearse.mjs) | Passed | An open bid filled one of two SOL. Buyer and seller paid 0.10 and 0.05 respectively. Two ranked buyers shared first place at a common mark of 110. Their equal scores of 9.90 produced ranks 1, 1, 3. |
| [Domain journeys](../test/domains.mjs) | Passed | Eight distinct fresh canisters with the same verified image. Funding, insurance, vault, margin, swap, oracle, market and activity all completed. |
| [Populated KEEP](../test/upgrade.md) | Passed | One same-image upgrade preserved owner permissions, grant handles, round and oracle generations, active orders and funding receipts. A pending fetch completed one fill, another order expired, two deposits were claimed separately and a stake exited after cooldown. |
| [Takt grant check](grant.sh) | Conditional | The finite model satisfied `GrantOnce` and reached all five requested witnesses. The CLI reports implementation correspondence as unresolved. |

These are local execution and model results. The ranked test orders two
competing bids by server acceptance ID. It checks the observed ordering and
equal fees, without claiming fairness across every network schedule. The
snapshot exposes time in whole seconds. A first rehearsal could stop just
short of the nanosecond cutoff. The corrected test advances through the
entire cutoff second and checks both the clock and the pending phase. It
does not check the exact nanosecond of transition.

## What the native tests cover

- The spot engine matched 21 cases from [the reference fixture](../../reference/economics.json)
  at revision `087d668bfece20ccdc0646e284c55848b8d407ec`. The LP arithmetic
  matched five deposit and six exit cases from that fixture.
- [The mixed-order test](../src/engine/differential.rs) ran 16 deterministic
  paths of 256 actions with four players. After each action it recomputed
  holds and checked conservation of cash and SOL, including fees and dealer
  inventory. It also checked that no additional fills occur after expiry.
- [The funding comparison](../src/funding/tests.rs) explored valid prefixes
  up to six admissions, confirmations and claims for two assets at fixed
  prices, checking refusals and immediate replays along the way.

The [fixture limits](../src/venue/memory/v1.rs) include 16 seats, 128 order
slots, 128 wallet movement slots and 32 recent spot trades per market.
[Local Rechain storage](../src/history.rs) is bounded at 4,096 records and
20 MiB. A full history can refuse new actions. A passing run at the tested
sizes gives no guarantee of progress under saturation.

## Grant model and limits

TLC checked [the grant invariant](../src/workflows/grant/GrantSafety.tla)
on [the modeled operations](../src/workflows/grant/GrantOps.tla) composed
with the registered `multidex.grant` version 1 graph. The application check
generated 21,668 states, explored 4,220 distinct states to depth 8, and left
zero states queued. The operations check uses the same state space, so its
count is not added a second time.

- Two executions share two possible players. Each execution has at most
  two visits and each visit at most two attempts. Reaching the bound
  suspends that execution. A deposit reservation can interleave.
- The model checks one recorded first entitlement per player, a grant of
  250 only for the grant origin, and agreement with replayed owner state.
  Five witnesses reach a repeated claimant, distinct claimants, refusal,
  a blocked result after credit, and a competing deposit that wins the race.
- The grant node is local. This check models no ledger calls. The model
  abstracts Rust decisions and time, and assumes SDK dispatch, memory
  behavior and IC rules. It establishes neither eventual recovery nor
  equivalence between every installed execution and the model.

## Local evidence

The final build is in `artifacts/simulator/`. Its `results/` directory
contains the native and build logs, `rehearse.json`, `domains.json`,
`domains.log`, `upgrade.json`, `grant.json`, `test-inputs.sha256` and
`checks.log`. The detailed TLC logs and witness traces are under
`target/grant.rt568t2w/proof/`. These are generated local outputs.

| Artifact | SHA-256 |
|---|---|
| `multidex.manifest.json` | `e6d420bc422dfc7704286cdc79b0209b83380f5022800375d549d260556ab393` |
| `multidex.wasm` (1,531,054 bytes, wasm64) | `b9a6a9fd5cd4262173be894d58c345eead755bd27e51e826487efef7123d0ebc` |
| PocketIC Server 16.1.0 | `9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4` |
| TLC JAR | `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88` |

The installed reports and the grant report refer to the same manifest and
Wasm. The SDK emitted list-encoding suggestions and warned that the
insurance functions `penalty` and `absorb` were unused in the release build.
The installed tests do not establish that these helpers run in live flows.

## Reproduce

Run from `multidex/` using the pinned Rust toolchain, CDK RSX 0.1.5, Node.js
24, PocketIC Server 16.1.0, JDK 21 and TLA+ tools 1.7.4. The example uses
a populated Cargo cache, a local `pocket-ic` executable, and the SDK's
configured PocketIC library directory on this Nix host. On other hosts
adjust that directory or omit it when the binary needs no extra libraries.
Keep the frozen directory and all build outputs in place for receipt checks.

The original build detected an edit in `proof/allowance/AllowancePull.tla`
during inventory verification and stopped. A first snapshot under Cargo's
target directory excluded most app sources from the build inventory. The
grant check rejected that receipt. The commands below put the snapshot
outside Cargo's target directory and explicitly include the Takt graph.
Keep the same `CARGO_TARGET_DIR` when running the grant check.

```bash
set -euo pipefail
export PATH="$(dirname "$(rustup which rustc)"):$PATH"
export RUSTC="$(rustup which rustc)" RUSTDOC="$(rustup which rustdoc)"
export POCKET_IC_BIN="$(command -v pocket-ic)"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
export TLC_JAR="${TLC_JAR:-$PWD/target/tools/tla2tools.jar}"
unset MDX_DOMAINS
npm ci --ignore-scripts --prefix test
cargo test --locked --lib

app="$PWD"
mkdir -p artifacts
frozen=$(mktemp -d "$app/artifacts/simulator-source.XXXXXXXX")
mkdir "$frozen/test"
cp -R Cargo.toml Cargo.lock rust-toolchain.toml build.rs src "$frozen/"
cp test/{rehearse,upgrade,domains,funding,insurance,vault,margin,swap,oracle,market,activity}.mjs \
   test/package*.json "$frozen/test/"
out=$(mktemp -d "$app/artifacts/simulator.XXXXXXXX")
export CARGO_TARGET_DIR="$app/target"
(
  cd "$frozen"
  cdk-rsx build --locked --offline --out-dir "$out" \
    --source-file src/workflows/grant/grant.takt.json \
    --source-file src/workflows/grant/GrantOps.tla \
    --source-file src/workflows/grant/GrantSafety.tla \
    --source-file src/workflows/grant/GrantSafety.cfg
)
manifest="$out/multidex.manifest.json"
cdk-rsx verify "$manifest"
cdk-rsx upgrade preflight --baseline "$manifest" --candidate "$manifest"
for name in rehearse domains; do
  cdk-rsx test --artifact "$manifest" --scenario "test/$name.mjs" --output "$out/$name.json"
done
cdk-rsx upgrade rehearse --baseline "$manifest" --candidate "$manifest" \
  --scenario test/upgrade.mjs --output "$out/upgrade.json"
bash verification/grant.sh "$manifest"
```

The reproduction commands use fresh output directories to preserve the
recorded receipts and JSON reports. The last command prints the location
of its separate proof report under `target/`.
