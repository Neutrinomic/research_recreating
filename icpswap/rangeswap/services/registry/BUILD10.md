# Registry build 10

This supplement updates the [registry guide](README.md) for the local build tested against guarded9-main. It covers registry approval, governance history and KEEP. No fleet or mainnet operation ran.

## Creator and operator experience

A creator who already has a pool keeps the same creation number, pool principal, wallet balance and receipts. The old registry rejects the new successor digest. If governance has already upgraded the pool, status and retirement stay unavailable until the upgraded registry authenticates and records the transition. The [populated rehearsal](test/rotation10.mjs) verifies that exact sequence. Operators should upgrade the registry first to shorten this gap.

The pool keeps its access grants and controller freeze. An operator with an existing pool grant still cannot lift the freeze. Previous commands with no history cursor remain direct receipts. No new history record can be attached to one of them. Fresh commands against either reviewed tenth-build image check the exact Mode, Rule or Orders record on the pinned pool. A later change of state alone cannot settle a sent command.

## Eligible images

| Artifact under `target/` | Prepared Wasm SHA-256 | Scope |
|---|---|---|
| `registry/guarded9-main/build` | `37c2d3a57c664f5db6dd144c2b972f6c868a8ada105dee55fb2c22012d6d1c5e` | Registry baseline |
| `reg10/qualified1/build` | `2257de52b3385595f930ad2695b177d18b7c224b3963c372b5a099e4696c01e1` | Registry successor prepared against that baseline |
| `candidate9` | `b4104e864987658adf6e81c0fc3d064ceb98a5aad47c6dfc1b52448d0241dd9b` | Sole eligible predecessor for upgrade910 |
| `upgrade910` | `c1f80824e010afd59be5aa6bb09d9923df6014df43bce37c3fd006c65ad15588` | Reviewed history peer and exact candidate9 successor |
| `candidate10` | `562c6c26d8b8078307ddc8eca834abe6393da25e9e5f45edd99f402e8a924ba1` | Reviewed history peer for fresh installation |

A governance approval selects a digest for provisioning. It cannot confer decoder support or qualify an arbitrary upgrade. The original candidate8 to upgrade89 rule still applies. Neither candidate10 nor upgrade910 has an approved outbound transition. Existing historical rotations remain replayable, including those from formerly opaque digests. The legacy gates for candidate8 and candidate9 still accept broader predecessor classes. Independently qualify every supported pair before using them. No upgrade from upgrade89 to either tenth-build image was qualified.

## Operator checks

1. Confirm exact artifact and client hashes. Use a verified registry predecessor, the matching compiler policy, stable owner declarations and the original KEEP options. Prepare an independently protected recovery snapshot and a rollback plan. The registry does not verify a backup.
2. Check outstanding registry commands, physical callbacks and the remaining policy edit budget. Resolve all waiting or sent batches targeting the creation. Leave room for at least the approval and the recording. Keep governance and the registry as the only pool controllers.
3. Protect unrelated admissions during maintenance. Preserve the controller freeze and request dispatch pause. Wait for call and timer callbacks to drain. Upgrade the registry before the pool when possible. Confirm the previous wallet, receipt and pin values via both generated clients. Resume manually only after a failed KEEP leaves the previous image paused and its state has been inspected.
4. For this transition use only the exact candidate9 predecessor and upgrade910 successor. Approve the target. Have the configured governance principal perform the pool upgrade with heap persistence and the original pre-upgrade hook. Check the activation and prior ownership on the retained state.
5. Call `record_pool_upgrade` using the active creation, pool principal, original digest, successor digest and current revision. An intervening approval invalidates this request. Reload the pin after a lost reply. A matching completed pin already records the change. Never reinstall merely because a response was uncertain.
6. Recheck the pool profile and controller freeze. Use governance to release the freeze deliberately. Check the post-upgrade observation cursor on fresh commands. If controller changes, truncated history or other ambiguity prevent verification, preserve the old pin and evidence for independent review. Restoring settings after a controller change cannot erase that change from management history.

## Evidence

The [complete plan](../../target/reg10/gate1/report.json) passed all 54 checks with no skips. It used the isolated compiler paths and prepared registry `7a098a2b454f7c29d34b9efe6284d6e2958ee26476822a9c441f48034f87fcc1`. Its 12 finite models checked 3,359 distinct states across separate state spaces, reached 65 witnesses and detected 29 deliberate faults. The [rotation model](proof/DigestRotation.tla) accounts for 892 states, 14 witnesses and six controls. All 35 native cases passed. One build and 11 installed checks completed. The [23-action fixture](src/book/guarded9.trace) came from the prior native reducer with synthetic future digest inputs. It compares selected state after each accepted prefix. The private registry journal has no public raw-record query.

The separate [exact-path build](../../target/reg10/qualified1/build/registry.manifest.json) used the original compiler paths and predecessor receipt. Its memory descriptor, Wire schema, generated client, codec and runtime remained byte-identical. The Wasm grew from 2,511,885 to 2,514,518 bytes. The local [recheck](../../target/reg10/verified10.json) binds all 97 proof inputs to this archive, the independently built plan archive and the checked source tree. It checks the immutable output hashes and 17 additional PocketIC reports.

| Exact-path example | Checked result |
|---|---|
| [Both upgrades](../../target/reg10/qualified1/dual.json) | Creator wallet, access grant, freeze, old observations, concurrent approval conflict, one pin change, three fresh linked controls and retirement |
| [Creator recovery](../../target/reg10/qualified1/registry.json) | One uncertain transfer reconciled, price and installation retained and new withdrawal completed |
| [Consent](../../target/reg10/qualified1/creator-keep.json) | Outstanding entitlement and debit remain usable through the original client |
| [Legacy receipt](../../target/reg10/qualified1/prior.json) | Old direct receipt remains cursor-free, new command gets its own authenticated observation |
| [New enrollment](../../target/reg10/qualified1/fresh.json) | Actual candidate10 enrollment, observed access, order changes and freeze protection |
| [Controller drift](../../target/reg10/qualified1/drift.json) | A later settings restoration fails to qualify a changed deployment history |

The first standalone legacy-receipt run lacked the local PocketIC package. The final run used the already installed registry test dependencies copied beside [that supplemental scenario](../../target/reg10/floor-keep.mjs). No dependency download or package lifecycle script was needed.

## Recheck locally

From the RangeSwap application directory, inspect [the verifier](tools/qualify10.py) and [the pinned archive reader](tools/recheck_archive.py). The archived inputs are checked as data. The optional `--historical` flag permits later source evolution by omitting the comparisons to the current proof inputs. The pinned release and plan reports are still required.

```sh
python3 -I -B services/registry/tools/qualify10.py
```

The prior release passed `cdk-rsx verify` while its original sources were still in place. After integrating the patch that command on the prior manifest reports a changed `proof/DigestRotation.tla`, as expected. Check its pinned archive instead. The [repeat rehearsal](../../target/reg10/recheck-current-keep.json) passed again after integration with the canonical scenario path.

For a new local rehearsal use the pinned CLI, installed JavaScript dependencies and the PocketIC binary from the existing setup. The compiler remaps use the original checkout and Cargo target directories. Use a fresh destination for every local report.

```sh
set -eu
root=$PWD
old="$root/target/registry/guarded9-main/build/registry.manifest.json"
new="$root/target/reg10/qualified1/build/registry.manifest.json"
export RANGESWAP_POOL_DIR="$root/target/candidate9"
export RANGESWAP_POOL_FRESH_DIR="$root/target/candidate10"
export RANGESWAP_POOL_SUCCESSOR_DIR="$root/target/upgrade910"
export CARGO_TARGET_DIR="$root/target/registry" CARGO_NET_OFFLINE=true
out=$(mktemp -d "$root/target/rehearse-registry10.XXXXXXXX")
cd services/registry
python3 -I -B tools/recheck_archive.py "$root/target/registry/guarded9-main" 1666af6da32e2f9421a6c040dc240537f1f83784f0615a6165a24c51b5fe5ade
cdk-rsx verify "$new"
cdk-rsx upgrade preflight --baseline "$old" --candidate "$new"
cdk-rsx upgrade rehearse --baseline "$old" --candidate "$new" \
  --scenario test/rotation10.mjs --pocket-ic "$POCKET_IC_BIN" --output "$out/dual.json"
cdk-rsx proof doctor
cdk-rsx proof check --out-dir "$out/plan"
```

The IC deployment record omits the heap setting and pre-upgrade hook choice. The registry relies on truthful management replies, qualified releases and governance preserving controller and code identity through the final commit. A compiler-policy match alone cannot demonstrate application compatibility. These bounded local results leave universal implementation correspondence, live governance, rollback safety, available storage, long-term capacity and independent review unresolved.

