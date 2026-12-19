# Registry build 11

This local rehearsal extends [build 10](BUILD10.md) to the indexed LP release. It covers registry eligibility, creator receipts, position migration and owner exit after retirement. No mainnet deployment, asset movement or fleet upgrade ran.

## User outcomes

* An existing pool keeps its principal, creator, creation number, access grants and controller freeze. In three populated tests the LP opened 64 positions, hit the old refusal, then opened position 65 through the old client after KEEP. Replaying the mint through the new client left 65 positions. After retirement, the owner closed position 1 and both ledgers paid the original position’s principal less their separate fees exactly once.
* A previously upgraded pool can advance a second time when the management history still proves both contiguous deployments. The previous registry could only recognize a predecessor that predated the pool’s admission. An [old-image control](../../target/reg11/old-negative.log) returned code 4 at the attempted new pin.
* A fresh candidate11 pool supports access, order and mode observations. Neither new KEEP artifact can substitute for the other. The fresh image is ineligible as a rotation target. Live pin changes also reject arbitrary source images for older targets.

## Exact images

| Artifact under `target/` | Prepared Wasm SHA-256 | Eligibility |
|---|---|---|
| `reg10/qualified1/build` | `2257de52b3385595f930ad2695b177d18b7c224b3963c372b5a099e4696c01e1` | Registry baseline |
| `reg11/qualified1/build` | `ee4ac234548f9f9ae3883cb2b4f166dc1cedd33877c38d76bf3806b439be9224` | Registry successor bound to the baseline |
| `candidate10` | `562c6c26d8b8078307ddc8eca834abe6393da25e9e5f45edd99f402e8a924ba1` | Sole predecessor for upgrade1011 |
| `upgrade1011` | `9251ec425260a47f4aee34946e59c9f24f9b3df5e9fefdd0d2cd2e9525f5e1fd` | KEEP from candidate10 |
| `upgrade910` | `c1f80824e010afd59be5aa6bb09d9923df6014df43bce37c3fd006c65ad15588` | Sole predecessor for upgrade911 |
| `upgrade911` | `020c8a347d0551c04c840f77039cd00b4f2064a0798f37c6f9f84aaf300f5ba5` | KEEP from upgrade910 |
| `candidate11` | `688ab8d9628f03c4c090cf2cbbdfa8c2559dd5c3367b925dad6e57e0c9dc22c0` | Fresh installation with governance history support |

[Live admission](src/observation.rs) preserves candidate8 to upgrade89 and candidate9 to upgrade910. The two exact, inert historical test predecessor digests remain eligible only for their original candidate8 or candidate9 targets. These local fixture transitions exercise the management record. No production qualifications are claimed for them. The original journal can still replay earlier accepted sources. Historical commands with a zero cursor cannot acquire a new observation retroactively.

## Operator procedure

1. Check the original manifest, peer and client hashes. Use the existing pool’s registered digest to choose the exact successor. Keep the original creation and pool principal. Review management history before starting. Avoid the operation if any evidentiary link is missing.
2. Resolve pending registry batch locks first. Reserve at least two policy edits per rotation. Keep the registry and governance as the sole pool controllers. Protect independent recovery evidence. Upgrade and verify the registry before upgrading pools to minimize time with a stale pin.
3. Preserve the controller freeze. Drain callbacks with `set_dispatch_paused(true)` before each KEEP. Require the exact target and predecessor receipts, prior hook and heap persistence. Independently validate the original positions, ownership, wallet, obligations and history. Management records alone cannot prove application compatibility.
4. Governance approves the precise target and performs the pool KEEP. Submit `record_pool_upgrade` using the active creation, pool principal, predecessor, successor and current revision. On a lost reply check the registered pin before any retry. A conflicting revision requires a new observation. Verify the fresh pool profile before releasing the freeze deliberately.
5. For a pool originally created on candidate9, record the candidate9 to upgrade910 transition before the upgrade to upgrade911. The [lineage check](src/rotation.rs) requires the approved intermediate upgrade to be governance-issued after admission. The second upgrade must follow it strictly in time and version. Both must be contiguous. Only controller setup before admission may be skipped. A changed controller set between upgrades, missing origin, reinstall, truncated base record or later snapshot leaves the old pin in place. Restoring settings alone cannot repair missing lineage.

The query reads the last 20 management changes and can fail closed when earlier evidence is unavailable. Directly admitted upgrade910 images take the ordinary one-step route. The linked route appends a distinct private `RecordLinkedUpgrade` action. The prior action tags, identity history contract and owner layout are unchanged. Any successor reducer must retain this new tag.

## Evidence and bounds

The [complete plan](../../target/reg11/gate1/report.json) passed all 64 checks without skips. The 12 finite models covered 4,557 states and 73 witnesses across separate state spaces. They caught 35 deliberate faults. The native suite passed all 37 cases. The plan also built one image and ran 15 installed scenarios. The [rotation model](proof/DigestRotation.tla) explored 2,090 states and reached 22 witnesses across eleven source and eight target classes. Twelve deliberate faults included crossed releases, opaque sources, wrong issuer and a missing intermediate deployment. Two prior native traces of 23 actions each check selected owner projections after every prefix, including the original accepted upgrade action and authenticated observations.

The isolated plan build used Wasm `66637986f8965b9be2e2485c69eda0900e1ec7862d8834c3c29d727b999ae5b4`. The [exact-path registry](../../target/reg11/qualified1/build/registry.manifest.json) retained the original compiler policy and predecessor receipt. Its memory descriptor, generated client, schema, runtime and codec remained byte-identical. Prepared Wasm grew from 2,514,518 to 2,520,735 bytes. The [receipt check](../../target/reg11/verified11.json) links the 678 archived inputs, 111 matching proof inputs and 22 separate installed reports, including five populated registry transitions. The [canonical repeat](../../target/reg11/current-linked.json) reproduced the linked transition with the integrated sources.

| Exact-path report | Checked outcome |
|---|---|
| [Single](../../target/reg11/qualified1/single.json) | candidate10 to upgrade1011 with old and current clients |
| [Direct](../../target/reg11/qualified1/direct.json) | Initially admitted upgrade910 to upgrade911 |
| [Linked](../../target/reg11/qualified1/linked.json) | candidate9 to upgrade910 to upgrade911 on one active creation |
| [Drift](../../target/reg11/qualified1/drift.json) | Changed controllers invalidate the lineage even after restoration |
| [Fresh](../../target/reg11/qualified1/fresh.json) | candidate11 enrollment, governance observations and paid exit |
| [Creator recovery](../../target/reg11/qualified1/retention.json) | Restored pending debit, original entitlement and deferred pool installation |
| [Consent](../../target/reg11/qualified1/creator-keep.json) | Original and current clients preserve pending creator rights |

## Local recheck

Inspect [the verifier](tools/qualify11.py), [its predecessor](tools/qualify10.py) and [the archive reader](tools/recheck_archive.py). Run from the application directory. The old manifest refers to source files changed by this patch. Use its pinned archive after source evolution. The optional `--historical` flag on the current verifier omits only current working-source comparisons, retaining the pinned archives and reports.

```sh
python3 -I -B services/registry/tools/qualify11.py
```

With the pinned CLI, existing test dependencies, `TLC_JAR` and `POCKET_IC_BIN` available, create new local reports in a fresh directory.

```sh
set -eu
root=$PWD
old="$root/target/reg10/qualified1/build/registry.manifest.json"
new="$root/target/reg11/qualified1/build/registry.manifest.json"
export RANGESWAP_POOL_DIR="$root/target/candidate9"
export RANGESWAP_POOL_FRESH_DIR="$root/target/candidate10"
export RANGESWAP_POOL_SUCCESSOR_DIR="$root/target/upgrade910"
export RANGESWAP_C11="$root/target/candidate11"
export RANGESWAP_U1011="$root/target/upgrade1011"
export RANGESWAP_U911="$root/target/upgrade911"
export CARGO_TARGET_DIR="$root/target/registry" CARGO_NET_OFFLINE=true
out=$(mktemp -d "$root/target/rehearse-registry11.XXXXXXXX")
cd services/registry
cdk-rsx verify "$new"
cdk-rsx upgrade preflight --baseline "$old" --candidate "$new"
for scenario in rotation11 rotation11-direct rotation11-linked; do
  cdk-rsx upgrade rehearse --baseline "$old" --candidate "$new" \
    --scenario "test/$scenario.mjs" --pocket-ic "$POCKET_IC_BIN" --output "$out/$scenario.json"
done
cdk-rsx proof doctor
cdk-rsx proof check --out-dir "$out/plan"
```

These are bounded local results. Governance must maintain the verified controller set and code while an asynchronous check runs. The registry does not verify backup integrity, physical heap persistence or the application’s state migration. Universal implementation correspondence, independent production review, long-term capacity and fleet rollback remain unresolved.

