# Certified replay through the indexed pool migration

This local PocketIC exercise uses one canister and the three pinned releases. It compares the final book rebuilt from genesis with the book preserved through two actual KEEP upgrades.

| Image | Certified records | Settled admissions | Positions | Ranges | Ticks | Paid receipts |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| candidate9 | 32,776 | 32,768 | 32 | 1 | 2 | 2 |
| upgrade910 | 32,819 | 32,780 | 32 | 1 | 2 | 12 |
| upgrade911 | 32,858 | 32,815 | 65 | 34 | 68 | 13 |

The local run took 152.4 seconds, including 16 seconds for the page scan. The evidence check matched all three manifests and 73 recorded source, workflow and fixture inputs. Separate checks rejected a missing intermediate verification, changed source digest, changed count, substituted manifest and substituted Wasm digest. TLC visited 15 distinct states, reached all three witnesses and detected all three deliberate faults.

| Local report | SHA-256 |
| --- | --- |
| [Both KEEP stages](target/run-7mz2z7g9/keep.json) | `fd51306a7145c63b53c19a554285f1f5bcd01c60ed7efffbeca94975304ec490` |
| [Forward replay](target/run-7mz2z7g9/replay.json) | `5bb76952c8738f8736e255f5dc77ba99cee68d39c4b02aaee86af9d29c30e5ee` |
| [Registered checks](target/checked/report.json) | `b4aed929d580bf099b6f5e72fe7edfbf27d7c6c0f05feb4394c0f6ec4449fe01` |

## What it checks

1. [The seed](../continued-audit/scenario.mjs) fills the original 32,768 admissions across 32 owners. The [installed scenario](../../test/continued-indexed.mjs) checks the first upgrade, processes 12 more requests, fences the pool again and checks the second upgrade with the old, intermediate and current clients. The clients compare balances, request status, position rights, custody, tick and range snapshots. A second swap, withdrawal and 33 mints exercise the new indexes beyond the old 64-position limit.
2. [The wrapper](scenario.mjs) retains the certified tip immediately before each KEEP. While trading is closed and payment queues are empty, it briefly resumes dispatch for certificate maintenance and restores the pause. It checks the current certified tip, reads every history page as controller and requires the same tip and record count afterwards. [The existing verifier](../backup/verify.mjs) checks the local subnet certificate, source, time, witness and tip. All 4,108 pages, including the oldest two records, must link back to genesis through both earlier certified hashes at their original heights.
3. [The launcher](check.py) verifies the three manifest digests, runs both preflights and copies only the frozen Rust and workflow inputs covered by the final build receipt. In this disposable copy it extends the test module of [the frozen reader](../../target/src-upgrade911/src/audit.rs) with [one native test](replay.rs). A new empty indexed book consumes the authenticated original records in ascending order through the final release's normal deterministic reducer. This path is independent of the installed storage conversion.
4. The test increments the embedded height in a detached copy of each of the 12 Continued and 35 Expanded actions. The reducer must refuse each altered action at its genuine index. After the first Expanded action, replacing its successors' tag with Continued must also fail at all 34 remaining admissions even though the fields, height and wire encoding are valid. Each original record must still apply.
5. The native test checks the old prefix count and hash. At both the intermediate and final heights it compares ledger IDs, fees, mode, inventory, price and growth, all 32 balances and owner pages, every live position and claimable amount, all range snapshots, initialized ticks, exact price numerators and bitmap words. It checks each request index, settlement flag and paid receipt link in the replay. The 45 intermediate and 80 final status queries cover both original deposits, all post-boundary requests and each other owner's newest operation. Encoded fields, including execution IDs and ledger block numbers, must agree.
6. [The evidence check](attest.py) compares both preflights, installed and native reports, manifest and image identities, supplemental scripts and the frozen input inventory. It validates saved local evidence without starting another replica. The [model](proof/IndexedReplay.tla) checks a five-action abstract replay with a non-admission event. Its three controls deliberately skip height validation, accept a prefix or allow a tag downgrade.

## Reproduction

Review all scripts, the [proof plan](proof/verification.toml), [build script](../../target/src-upgrade911/build.rs), [seed workload](../../test/continued.mjs), [chunk installer](../../test/chunked.mjs), [fixture helpers](../../test/rehearse.mjs), [PocketIC adapter](../upgrades/pocket.mjs), [ledger codec](../../peers/ledger/idl.mjs), linked dependencies and lockfiles. The exercise requires the original three prepared outputs and their recorded paths, frozen source in `target/src-upgrade911`, the built fixture ledger, cached Cargo and npm inputs and installed locked dependencies in the parent test and imported service directories. Use the pinned Rust toolchain, CDK RSX 0.1.5, Python 3.11+, Node 24, Java 21, TLA+ 1.7.4 and PocketIC 16.1.0. Set `TLC_JAR` and `POCKET_IC_BIN` to verified local tools.

Run from this directory. The launcher prints a new evidence directory on success.

```sh
set -eu
mkdir -p target
run=$(mktemp -d "$PWD/target/check.XXXXXXXX")
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$run/design"
npm ci --offline --ignore-scripts --no-audit --no-fund
python3 -I -B check.py >"$run/progress.log"
export RANGESWAP_INDEXED_EVIDENCE=$(sed -n 's/^Completed //p' "$run/progress.log")
python3 -I -B attest.py
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$run/checked"
```

## Boundaries

Private frames use a mode-0600 file inside a temporary private directory. Normal completion and handled failures remove the exchange and source copy. Run on a private host because forcible termination can interrupt cleanup. Reports contain digests, counts, timing and local tool paths. They depend on the trusted local runner. They do not independently certify user queries, ledger state or the host.

This checks one workload on one local subnet, with the original pool serving every record. It does not cover archive routing, restore live Store or asynchronous execution queues, dispatch calls, prove unbounded equivalence or establish production capacity. The model abstracts certificate verification and monetary calculations.
