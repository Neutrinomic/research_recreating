# RangeSwap

RangeSwap is a Rust implementation of the ICPSwap V3 backend using CDK RSX. The current local tests used **pool C15, registry V7, fee receiver V5 and catalog V2**. [Open the ICPSwap comparison](../info/index.html#comparison) in a browser to explore the results offline.

**Use disposable PocketIC installations and test assets only.** [Release blockers](IMPLEMENTATION.md#release-blockers) include recovery from unresolved payments, finite histories, migration, operations and independent review.

## Which results apply?

| Question | Evidence | Scope |
|---|---|---|
| What is formally verified? | [Seven claims](../info/index.html#cmp-formal) and [proof replay](../comparison/icpswap-c15-r2/README.md) | Z3 checks two inductive models. TLC explores bounded designs. The link to the current Wasm remains open. |
| Which user journeys ran on the current builds? | [C15 acceptance matrix](services/journeys15/README.md) and [results](services/journeys15/evidence.json) | Three 22-scenario runs and two extra delivery checks. Each of the [22 specified journeys](../SPEC.md) has at least one local exercise. Scenarios overlap. |
| What was compared with ICPSwap? | [Comparison records](../comparison/icpswap-c15-r1/README.md) and [method](../info/RSX-COMPARISON.md) | Six journeys have matched outcome samples on both pools. Two more appear during setup. The other 14 have no paired sample. |
| Did the upgrade preserve a payment? | [C14 → C15 maintenance](services/collector15/README.md) and [offline replay](services/collector15/replay.html) | Follow the pool reserve, ledger receipt and receiver confirmation after a lost reply. The result applies to the tested predecessor. |
| How closely do the APIs match? | [Method inventory](../PARITY.md) | The 263 declarations are assessed through build 13. The inventory includes partial, changed and open contracts. |
| What can a wallet or operator do? | [Implementation and recovery guide](IMPLEMENTATION.md) | The guide links to the builds used for individual tests, including earlier capacity and upgrade exercises. |

## Source and build versions

The [Cargo project](Cargo.toml) in this directory builds the **C14 baseline**. For current native tests, [assemble the four crates](#start-from-a-checkout) from the checked-in sources. The installed campaign used the [pool staging tool](services/protocol-claims/stage.py) to apply the [C15 changes](services/protocol-claims/overlay/src) to a sealed copy of C14. The [registry staging tool](services/protocol-claims/registry/stage.py) applied [V7](services/protocol-claims/registry/README.md) to the sealed V6 registry.

C15 adds the public `token_amount_state` and `claim_log` queries. The [protocol claims guide](services/protocol-claims/README.md) explains gross credits and gaps in migrated history. The [V5 fee receiver](services/fees-v5/README.md) can withdraw the credit separately. The [V2 catalog](CATALOG14.md) indexes pools, holdings and fills. The pool uses IC Wire for application calls, Candid for ICRC, Rechain for decisions, Takt for funding and payments, and Reactor for scheduling and activity delivery.

## Start from a checkout

Open [the report](../info/index.html) or the [payment replay](services/collector15/replay.html) directly from disk. Both work without a server. The following commands run from `rangeswap/` with Python 3.11 or later. Review the [integer oracle](tools/check_vectors.py), [comparison checker](../comparison/icpswap-c15-r2/build.py) and [source assembly tool](../tools/current.py) first.

```sh
python3 -I -B tools/check_vectors.py
python3 -IB ../comparison/icpswap-c15-r2/build.py
python3 -IB ../tools/current.py --out ../target/current
```

The first two commands check the [saved arithmetic examples](evidence/vectors.json) and reconstruct the comparison in memory. The third checks the [source hashes](../tools/current.sha256) and writes four native crates to a **new** directory. Omit `--out ../target/current` to check the sources without writing files.

With the [pinned Rust toolchain](rust-toolchain.toml) and locked dependencies cached, review [build.rs](build.rs) and run the C15 pool tests in the assembled directory. The README at the [repository root](../) covers all four services.

```sh
(cd ../target/current && cargo test --locked --offline --lib)
```

The [private history test](AUDIT.md) needs a separate local capture and is skipped by default. Native tests exercise the Rust code. They do not reproduce the archived Wasm or PocketIC runs. See [the legacy pool instructions](#run-the-local-pool) for C14 Wasm and simulator tests.

## Recheck C15 in the prepared workspace

A source checkout alone lacks the sealed build inputs, generated `target/` trees, installed Node dependencies, cached ledger modules, archived run directories and proof logs used by the campaign. Some links in the service guides and historical records point into these local directories. The scripts check exact hashes and absolute paths.

Review the [pinned inputs](services/journeys15/pins.json), [runner](services/journeys15/recheck.sh) and [campaign instructions](services/journeys15/README.md#reproduce-in-the-prepared-local-workspace) first. The prepared Linux host supplies user namespaces, Bubblewrap, Python 3.12, CDK RSX CLI 0.1.5, Node 24, PocketIC, Java 21 and TLC 1.7.4. From `rangeswap/`, the first command verifies saved results. The second repeats that check, installs fresh local scenarios on the pinned images and reruns the delivery checks.

```sh
bash services/journeys15/recheck.sh
bash services/journeys15/recheck.sh --fresh
```

For separate rebuilds and tests see the [C15 staging and verification guide](services/protocol-claims/README.md#recheck) and [V7 build instructions](services/protocol-claims/registry/README.md#local-verification). The [comparison package](../comparison/icpswap-c15-r1/README.md#reproduce-the-report-offline) has its own inputs and tools.

## Wallet and operator guides

These guides include earlier clients and rehearsals. Check the version named in each guide against the [current journey matrix](services/journeys15/README.md) before applying a result to C15.

| Task | Guides |
|---|---|
| Find or recover a payment | [Owner activity](services/owner-activity/README.md), [payout queue](services/payout-queue/README.md), [receipt finder](services/receipts/finder/README.md), [guarded withdrawals](services/guarded-exit/README.md), [pool renewals](services/renewals/README.md) |
| Create a pool or recover a creator payment | [Decimal checks](services/creator/pricing/README.md), [creator wallet](services/creator/recovery/README.md), [exit recovery](services/creator/exit-recovery/README.md), [registry V6 review](services/registry-v6/README.md), [manager comparison](services/registry-v6/PASSCODE.md), [ledger checks](services/registry-v6/registered/README.md) |
| Find positions or estimate earnings | [Portfolio recovery](services/portfolio/README.md), [LP income](services/portfolio/income/README.md) |
| Trace revenue | [Collection costs](services/protocol-claims/profile/README.md), [conversion and balances](services/fees-v5/operator/README.md), [receiver and governance receipts](services/receipts/revenue/README.md), [earlier V4 receiver](services/fees-v4/README.md) |
| Inspect private transactions | [Receiver](services/transaction-receiver/README.md), [operator history](services/transaction-history/README.md), [audit reader](services/transaction-audit/README.md) |
| Maintain a registered market | [Installer](services/release-images-v2/README.md), [batch client](services/installer-roster/README.md), [C14 upgrade paths](REGISTRY14.md), [registered batches](services/upgrade14/README.md), [activity delivery](services/upgrade14/connected/README.md), [staged returns](services/upgrade14/returns/README.md), [renewed withdrawals](services/upgrade14/renewed/README.md) |

## Run the local pool

**Legacy C14 workflow.** Run these commands from `rangeswap/` in a separate working copy if you have a prepared C15 workspace. The dependency installation replaces `test/node_modules`, which the C15 campaign checks by digest. These commands exercise the C14 sources and produce new local artifacts.

The default build starts empty. A registry-created market uses `authorize_registry` and `activate_pool`. Only the explicit `local-fixtures` feature includes the controller-only `configure` route and its A3 seed. Use it solely with disposable test vaults containing the backing assets.

Use the [pinned Rust toolchain](rust-toolchain.toml) with `wasm32-unknown-unknown`, CDK RSX CLI 0.1.5, Node 24, Python 3.11+, Java 21 and PocketIC 16.1. Set `TLC_JAR` and `POCKET_IC_BIN` to absolute local paths. Review the [build script](build.rs), [ledger fixture](peers/ledger/README.md), [test scenario](test/rehearse.mjs) and [chunked installation adapter](test/chunked.mjs) before executing. Run from `rangeswap/` with cached dependencies and fresh output paths.

```sh
cdk-rsx skills sync --agent codex
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir target/first-design
cdk-rsx takt check-project --offline
npm ci --offline --ignore-scripts --prefix test
cargo test --locked --offline --lib
cargo test --locked --offline --manifest-path peers/ledger/Cargo.toml --target-dir target/ledger
cargo build --locked --offline --manifest-path peers/ledger/Cargo.toml --target-dir target/ledger --release --target wasm32-unknown-unknown
node --test test/wallet/*.test.mjs
peer=target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm
cdk-rsx build --features local-fixtures --offline --locked --generated-dir services --source-file "$peer" --out-dir target/local
image=target/local/rangeswap.manifest.json
cdk-rsx verify "$image"
for name in rehearse liquidity automation fees recovery retirement monitor consent wallet/scenario history explain payouts projections; do
  cdk-rsx test --artifact "$image" --scenario "test/$name.mjs" --output "target/local-${name%/scenario}.json" || exit 1
done
```

For the unseeded image, use the same prepared peer and scratch paths. The protection test checks that even the controller cannot invoke the fixture and a retired owner can withdraw after the ledger fee changes. The pressure test deliberately leaves 383 uncertain obligations on a disposable subnet.

```sh
cdk-rsx build --archive-sources --offline --locked --generated-dir services --source-file "$peer" --out-dir target/empty
image=target/empty/rangeswap.manifest.json
cdk-rsx verify "$image"
for name in protection payouts payout-pressure history automation retirement budget wallet/return diagnostics restart-jobs; do
  cdk-rsx test --artifact "$image" --scenario "test/$name.mjs" --output "target/empty-${name##*/}.json" || exit 1
done
```

[Use the official DFINITY ledgers](test/official/README.md) to check Candid and archive interoperability. The [certified receipt client](services/receipts/README.md) checks the tip and archive continuity. The [private history rehearsal](AUDIT.md) supplies the fixture for the separately gated native replay test. Follow [the upgrade guide](UPGRADE.md) for KEEP and its refusal control.

The earlier companion apps have separate manifests and proof plans. See [registry](services/registry/README.md), [catalog](services/index/README.md) and [fee receiver](services/fees/README.md). Their tests pin the pool image and, where needed, the registry. Run them again after either changes.

## Reproduce the app design checks

Use CDK RSX CLI 0.1.5, Python 3.11 or later, Java 21 and the [TLA+ tools 1.7.4 JAR](REFERENCE.md#reproduce). Set `TLC_JAR` to its absolute path. The expected SHA-256 is `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`. From this directory review the [proof plan](proof/verification.toml) and run the following commands.

```sh
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir target/my-review
python3 -I -B tools/design_evidence.py target/my-review > target/my-review.json
cdk-rsx takt check --offline design/swap.takt.json
cdk-rsx takt check --offline design/payment.takt.json
```

Choose a fresh output directory for each run. The offline commands require cached generator dependencies. The [evidence summarizer](tools/design_evidence.py) checks the source, configuration and report hashes, completed searches, path witnesses and fault traces before printing JSON. Compare its counts and controls with the snapshot. TLC can select different valid witness paths. Inspect each model's `summary.json`, `Safety.log` and witness logs. A control succeeds only when the nominated violation is detected. The app plan includes the IC and optional ICRC libraries. The [evidence snapshot](evidence/design.json) records results, model digests, loaded modules and counterexamples from the reviewed run. Regenerate the proposed workflow viewer to a fresh path with the following command.

```sh
cdk-rsx takt view design/swap.takt.json design/payment.takt.json \
  --guide design/workflow-guide.json --focus rangeswap.swap/Decide \
  --connect rangeswap.swap/Recorded=rangeswap.payment --output target/workflows.html
```

## Reproduce the independent math and SDK checks

Use the 64-bit Z3 4.15.4 executable for induction. The shared checker uses a fresh SDK export. Skip the export command if the matching kit is already present. The runners check pinned inputs and write their evidence in fresh directories under `target/`.

```sh
python3 -I -B tools/check_reference.py
cdk-rsx model export --target ic --standard icrc target/full-kit
python3 -I -B tools/check_shared.py
python3 -B tools/check_arithmetic.py
python3 -I -B tools/check_vault.py
python3 -I -B tools/check_vectors.py
```

See [IC and ICRC examples](REFERENCE.md), [shared protocol cases](SHARED.md) and [integer vectors, payout and vault induction and SDK models](ARITHMETIC.md). Reference checks establish SDK example behavior only. The arithmetic report separates the two RangeSwap induction proofs and pricing fixtures from those SDK checks. For implementation evidence see the [Rust tests](services/protocol-claims/README.md#checks-and-measurements) and [installed C15 scenarios](services/journeys15/README.md). These exercise specific paths. The correspondence between the full implementation and its models remains open.

## Earlier releases

- [Build 14 journeys](services/journeys14/README.md) and [build 13 journeys](services/journeys13/README.md) record earlier combinations of services. The [large position and tick tests](services/owner-activity/regression/README.md) on those builds do not establish C15 capacity.
- [Build 13 transactions and upgrades](BUILD13.md), [cost comparison](evidence/comparison13.html) and [seeded workloads](evidence/workload13.json) cover build 13.
- [Build 12 recovery](BUILD12.md), [build 11 results](BUILD11.md), [build 10 exit limits](BUILD10.md), [Neon review](NEON-REVIEW.md) and [Fable review](REVIEW-RESULTS.md) retain their original scope.
