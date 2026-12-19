# Certified replay after terminal withdrawal recovery

A wallet can exhaust both protected withdrawal allowances and reach the last ordinary request number while still holding unused credit. On the C11 → C12 KEEP path, the ordinary deposit with ID 1, the first renewal for ledger 0 and the first renewal for ledger 1 are three different operations. This exercise asks whether a fresh book reconstructed from the entire certified history agrees with that distinction in the upgraded canister.

## Local results

The full run passed in 202.3 seconds. It archived and reopened 4,112 encrypted pages, two certificates and a completion seal. All 32,890 records matched through the C11 prefix and genesis. Native replay matched every queried status and rejected 66 altered or repeated renewal actions. The checker matched 89 run inputs and 19 outputs per release. It checked 478 project files for C11 and 508 for C12. The finite model visited 26 distinct states, reached all three witnesses and caught all six deliberate faults. Seven altered local reports were rejected.

| Report | SHA-256 |
| --- | --- |
| [Installed KEEP](target/run-qajr7145/keep.json) | `f82a2977f4679eaa98abfbd5001a1e9a056d7cc867c75d8ba0dbfc551e07eb4d` |
| [Native replay](target/run-qajr7145/replay.json) | `34dc088bf776cb02547f854ed30f913e3e60e8c547bc6d6518072b476949aaab` |
| [Registered checks](target/checked/report.json) | `7d4a161932f4019f9acbae3bdaab71c0a20f0b0518fbee8bcd447962cf9391bc` |

## Checks

1. [The canonical seed](../../test/renewal/terminal.mjs) admits 32,767 requests on C11, transfers the final position, and deliberately receives 16 definitive refusals from the two ICRC ledger fixtures. The last ordinary ID is exactly 18,446,744,073,709,551,615. The account has no positions, eight spent exit attempts per asset, 4,000 available on each ledger and nothing reserved. [The wrapper](scenario.mjs) briefly permits dispatch maintenance on the closed and drained pool and restores the pause. It requires a certificate at exactly 32,842 records before KEEP.
2. [The installed recovery](../../test/renewal/recovery.mjs) checks the original state with both clients. It tests a fee refusal and fee refresh, cooldown, shared capacity, two paid renewals and one uncertain reply settled against the correct ledger block. The ordinary highest ID never changes. The two renewal sequences end at 10 and 1.
3. [The local archiver](archive.mjs) verifies the installed module and controller reads, uses the trusted PocketIC subnet key and clock, and saves both certificates and every verified C12 page in [the encrypted fixture vault](../backup/fixture.mjs). Each page contains at most eight original records. A second certificate and metadata check must show the same final revision and tip before sealing. The [V3 verifier](../backup/verify.mjs) checks original commitments, identity hooks, source, chain 0, genesis and every parent hash. [The C12 certificate reader](tip.mjs) uses the same witness paths and official agent library. Its upper bound is 4,524,288 physical records, including four per reserved renewal. C11 retains its original 4,000,000 bound.
4. A separate reader reopens the encrypted objects without any peer connection or clock. It verifies both certificates at their saved observation times, requires the certified C11 hash at its original height and checks through genesis. The C11 client must decode every page containing a new record as an opaque block envelope. Deliberately missing and substituted pages and a wrong earlier tip must fail. The reader returns no partial list to the native replay.
5. [The launcher](check.py) verifies the [pinned images and helper digests](pins.json) and copies the final canonical Rust and workflow files covered by its build receipt. In the temporary test module of [the frozen reader](../../target/src-upgrade1112/src/audit.rs) it adds [one local test](replay.rs). This checks each original block forward, applies the real deterministic reducer and compares the retained ordinary rows at the certified prefix and final tip. A renewal must reserve the full selected balance immediately and retain the exhausted ordinary counter. For each of 11 renewals the reducer rejects a detached ID gap, wrong route, other ledger, stale epoch, other owner and duplicate append. The wallet's idempotent retry is checked separately.
6. Each ordinary status is queried through the old client's paged owner view, including the end cursor at the maximum ID. Renewal statuses come from the selected-asset view. The Rust test checks all 32,784 retained rows are unchanged, accounts for every slot exactly once, and compares encoded statuses for all 32,795 requests, including fees, execution IDs and receipt numbers. It checks all 32 owners, all 32 positions, zero pending obligations and the four paid receipt links. Two receipts use block 2 on different ledgers. The two high index keys separately count 11 total renewals and two shared slots used.
7. [The evidence checker](attest.py) compares the saved reports to both manifest inventories and all pinned runtime helpers. The C12 KEEP build originally occupied the C11 source directory. The old release was then restored at that path. The historical [build-time verification](../../target/verify-upgrade1112.log) covers the original path. Repeating standalone `cdk-rsx verify` there now reports changed source. This check compares the separately frozen C12 project at `target/src-upgrade1112` to the C12 inventory by relative path, while checking the actual C11 project at its restored location. It also checks the prepared outputs in place. [Seven controls](controls.py) modify disposable copies of the reports and require the specific expected refusals.

## Reproduction

Review all linked sources, [the plan](proof/verification.toml), [the model](proof/RenewalReplay.tla), [the evidence checker](attest.py), [the build script](../../target/src-upgrade1112/build.rs), [the continuing load](../../test/continued.mjs), [fixture helpers](../../test/rehearse.mjs), [chunk installer](../../test/chunked.mjs), [PocketIC adapter](../upgrades/pocket.mjs), [ledger codec](../../peers/ledger/idl.mjs), and lockfiles. The required local inputs are the two completed artifacts and their recorded paths, frozen C12 source in `target/src-upgrade1112`, built ledger fixture, cached Cargo inputs and locked dependencies in the pool test, backup and upgrades directories. Use the pinned Rust toolchain, CDK RSX 0.1.5, Python 3.11+, Node 24, Java 21, TLA+ 1.7.4 and PocketIC 16.1.0. Set `TLC_JAR` and `POCKET_IC_BIN` to the verified local tools.

Run in this directory on a private host.

```sh
set -eu
mkdir -p target
run=$(mktemp -d "$PWD/target/check.XXXXXXXX")
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$run/design"
npm ci --offline --ignore-scripts --no-audit --no-fund
python3 -I -B check.py >"$run/progress.log"
export RANGESWAP_RENEWAL_EVIDENCE=$(sed -n 's/^Completed //p' "$run/progress.log")
python3 -I -B attest.py
python3 -I -B controls.py
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$run/checked"
```

## Boundaries

The first native run reached the final tip but expected only one extra index key. Inspection of the frozen [renewal index](../../target/src-upgrade1112/src/book/renewal.rs) showed two accounting keys. The revised test checks each exact value and requires one entry per request plus both counters. The rerun also groups independent encrypted file writes in batches of 32. Every write and sync must finish before sealing.

The finite model has two owners and two assets. It abstracts the prefix, authentication and payment outcomes. Three stands for the last ordinary ID because TLC does not represent the full unsigned 64-bit literal. The installed and native tests use the exact maximum. The harness limits this workload to fewer than 33,000 records and retains all decoded frames transiently. It tests neither maximum archive size nor production throughput.

The encrypted archive is an off-chain fixture. Every page comes directly from the original pool. The check assumes a trusted local replica, archive receipt, clock, reviewed clients and trusted owner queries. It does not test routing to a remote archive canister, independently certify ledger state, restore Store or regenerate Takt and Reactor queues. The nonextractable vault key is ephemeral. Temporary ciphertext, native source copy and the mode-0600 plaintext exchange are removed on completion or handled failure. Forced termination can interrupt cleanup. Only local reports, counts and digests are retained.
