# Authority checks for registered pools

These are local tests of [J2 and J21](../../../SPEC.md). **No new controller or trusted-origin capability is implemented.** The scenarios exercise three original ICPSwap factory requests that conflict with the current custody design. Successful refusal is evidence for an existing restriction. It does not establish upstream execution parity.

## Questions the tests answer

1. Can a privileged caller enable trusted-origin delegation on a pool? The [original batch](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapFactory.mo#L476) forwards an origin list to each target. RangeSwap limits custody discovery to ICRC-10 and ICRC-21. The reader must obtain explicit transaction consent or a narrowly scoped ledger approval.
2. Can a privileged caller add or remove a controller? The [original factory](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapFactory.mo#L589) can add controllers and protects itself against removal. This registry requires [exactly the registry and governance](../registry/src/management.rs) on each managed pool. [Upgrade evidence](../registry/src/rotation.rs) checks controller history. A limited administrator role grants no management authority.
3. Can the owner still recover funds after the refusals and a registry upgrade? The owner deposits 100 atoms through a real fixture allowance before maintenance. The test pauses registry dispatch, checks that callbacks drained, upgrades the populated registry, and reads the original deposit, owner balances, roles and market bindings through both registry clients. A permitted two-target administrative role grant and the owner's withdrawal then verify continued operation.

## Installed evidence

The [fresh test](target/checked/fresh.json) exercises registry V4 alone. The [KEEP rehearsal](target/checked/keep.json) exercises both V3 and V4. Each run creates two new unseeded candidate13 pools at tiers 3000 and 500. Only the registry receives KEEP. The fixture establishes the controller pair before admission. No real system or external wallet participates.

| Artifact | Prepared Wasm SHA-256 |
|---|---|
| [Registry V3](target/v3.json) | `617404e844daf55cb0680e7aecd259a916514f9556aa3805268fdef8e23065fb` |
| [Registry V4](target/v4-verify.log) | `c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4` |
| [Pool candidate13](target/candidate13.json) | `b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711` |

For each registry image under test, [the scenario](scenario.mjs) submits four valid [original Candid payloads](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/Types.mo#L508) as governance, the registry controller, a configured registry admin and the funded owner. The requests are `batchSetPoolIcrc28TrustedOrigins`, `batchAddPoolControllers`, and `batchRemovePoolControllers` applied separately to registry and governance. Both target IDs are in every request. Origin strings use the reserved `.invalid` domain and no network request is made to them.

Every call must report that the named update method is unavailable. A missing canister, unrelated error, wrong method, timeout or generic refusal fails the test. The test compares both targets' controller sets, versions and module hashes after **each** batch request. It also checks the direct origin setters, both query and update forms of the origin getter, ICRC-10 discovery, and rejection of unsupported ICRC-21 previews. After draining five extra rounds the pool records, registry state, ledger heights, balances and permissions still match. The separate consent previews are updates, so the test allows a version increase while requiring the same business state.

The [fresh log](target/checked/fresh.log) and [upgrade log](target/checked/keep.log) cover 48 batch requests across three observation groups. Each group also checks 12 direct setter attempts, six getter attempts and six unsupported previews. The admin cannot execute a privileged role grant. Governance can apply it once, and a repeated request returns the replay code. The resulting administrators still cannot set pool origins. A supported withdrawal preview shows the owner and selected asset. The owner sees 100 reserved and zero available while the ledger waits, then receives 97 after a fee of 3 once at block 2. Pending and completed retries, a changed amount under the same ID, and a replay of the deposit all preserve the single withdrawal and its receipt.

## Reproduce

Review [the plan](proof/verification.toml), [locked inputs](proof/dependencies.sha256), [assertions](checks.mjs), [host tests](checks.test.mjs), [scenario](scenario.mjs), [evidence checker](evidence.mjs) and imported local fixtures before execution. Use Node 24, RSX CLI 0.1.5, the pinned Java 21 and TLC 1.7.4 setup, PocketIC 16.1.0, and the exact prebuilt artifacts named above. Set `TLC_JAR`, `POCKET_IC_BIN` and any required `POCKET_IC_LIBRARY_PATH`. The registry and shared test directories also need their locked Node dependencies. Use this directory and fresh output paths.

```sh
set -eu
mkdir -p target
run=$(mktemp -d "$PWD/target/run.XXXXXXXX")
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --offline --out-dir "$run/design"
npm ci --offline --ignore-scripts --no-audit --no-fund
sha256sum --check proof/dependencies.sha256
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$run/checked"
node evidence.mjs "$run/checked"
```

[The model](proof/Authority.tla) abstracts one gross liability including fees, one successful withdrawal, four distinct roles, two pools and four operations in any order before and after KEEP. The [design run](target/design/report.json) reached 144 states and eight witnesses. Seven faults include a partial first-target edit, a missing controller, a new delegation, lost credit and a second payment. The [implementation plan](target/checked/report.json) adds 31 dependency pins, four host tests, two installed paths and independent comparison of both prepared interfaces and local receipts. The checker also rejected a [deliberately altered disposable log](target/broken-receipt.log).

These observations depend on the trusted local runner, fixed artifacts and fixture ledger. They do not prove all caller interleavings, upgrade safety for another release, production authorization or universal implementation correspondence. The registry source trees for V3 and V4 differ. Each CLI verification was captured against its own tree. The frozen manifest and output hashes remain available for independent review after later source edits.
