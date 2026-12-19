# J20 transaction export and certified replay

A wallet requests a withdrawal before the C12 → C13 KEEP. A fee change prevents payment, so the pool still reserves the funds. The same wallet trades after the upgrade and moves the market. The original withdrawal completes once at the corrected fee. The retained export leaves its original price absent. Can an operator recover that price without guessing from the later trade?

[The local rehearsal](check.py) checks this against both a fresh C13 installation and the populated migration. [The transaction contract](../../verification/transactions/CONTRACT.md) defines the sequence and field semantics. [The finite Rechain model](proof/TransactionReplay.tla) checks the authenticated cutoff and two orderings with five symbolic transactions spread over seven events. It reaches fresh, enriched and refused cases and rejects seven deliberate faults. The model treats certification and the specific arithmetic as assumptions.

## Recorded local results

The final run completed in 43.8 seconds. The C12 certificate covered exactly 104 records. The upgraded pool reported that same height and digest. After the later trade and payment, the final certified chain contained 109 records. The checker verified all 19 outputs per build, 508 project files for C12, 583 project files per C13 build and 100 replay inputs.

| Case | Certified records | History pages | Settled statuses | Private page pairs | Paid receipts | Recovered old markets | Recovered old LP commitments |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Fresh C13 | 99 | 13 | 29 | 24 | 22 | 0 | 0 |
| C12 → C13 KEEP | 109 | 14 | 31 | 26 | 23 | 30 | 14 |

Each private page pair is one query and its replicated equivalent. Both scenarios checked 14 LP commitments. The migration case also checked all 30 earlier statuses at the cutoff, including the open withdrawal. The finite model visited 33 distinct states, reached all three witnesses and caught all seven faults. The implementation checks passed for these cases. Universal correspondence remains unresolved.

| Local receipt | SHA-256 |
| --- | --- |
| [Preflight](target/run-_cvuafz8/preflight.json) | `090c7be6516e110421171c75ccbd8b352f2826dc1b44816dd05431dfaa2a6a4a` |
| [Fresh installation](target/run-_cvuafz8/fresh.json) | `e685b11e0741f7e6224c2dc96b02c6204b789e1af89b21370a8035f10d619dc1` |
| [Installed KEEP](target/run-_cvuafz8/keep.json) | `2caf27cdd818d2aa55982bcb480407a73ace57720b7884f359d5fc4a0d26472d` |
| [Native replay](target/run-_cvuafz8/replay.json) | `3fc056ee4e48a65f55917f9ecc754192b785a54980fd82a161720d5f9264091f` |
| [Registered checks](target/checked/report.json) | `b795b17418bf1dba3ff71a8f3bd325547344541d33d35efec3bd1f3e08d15f9f` |

## How the check works

1. [The financial flow](../../test/transactions/matrix-flow.mjs) activates a pool with two ICRC ledger fixtures and four actors. The [fresh test](fresh.mjs) checks the new archive from genesis. The [KEEP test](keep.mjs) adds [a held withdrawal](business.mjs), closes admissions and pauses dispatch after outstanding calls drain. The controller records the certified prefix and its tip. The old and current clients check the open withdrawal. After KEEP, the operator indexes two legacy slots. Operation 31 trades before slot 30 settles. Both completions stay out of view until the remaining legacy scan completes. The ledger records one payment despite a second resume attempt.
2. [The controller client](capture.mjs) compares the private query and replicated read bytes on every continuation, including an empty final page, and the first pending batch. Ordinary users must be denied. It durably stores and reopens the first page in the disposable [encrypted fixture vault](../backup/fixture.mjs), then acknowledges entries 3 and 1 twice. The archive must stay identical while the pending count falls by exactly two. Each actor separately reads their own operations and balances. The combined balances, reservations and inventory must equal the two fixture vaults.
3. [The history reader](history.mjs) pins the prepared module, source, controller, PocketIC subnet key and observation time. [The certificate reader](../renewal-audit/tip.mjs) uses the official IC agent library to bind the witnessed tip to certified data. [The page verifier](../backup/verify.mjs) checks every original, parent hash, source, index, domain and contract backwards through genesis. The C12 hash must occur precisely at its certified height inside the final chain. Both clients must accept each retained history page. The writer seals only an unchanged revision. An offline reader reopens the ciphertext, checks the certificates at the pinned times and verifies the entire chain again. A missing oldest page or changed checkpoint must fail.
4. [The native test](replay.rs) runs in a private copy of [the exact build's audit module](../../target/src-upgrade1213/src/audit.rs). It checks the original blocks forwards and feeds their payloads to the canonical Rust reducer twice. It observes the first market decision and first terminal event of each physical row directly after every change. It checks every settled row for immutability. It compares all four owner balances, statuses, fees, reserves, accounting totals, fee growth and price against the installed views at the cutoff and final tip. Every paid receipt has one slot, including ledger block zero.
5. The first projection retains all decisions from genesis. The second recreates the empty migration queue at the certified cut, reserves the already settled prefix and defers the entire scan until both later settlements finish. Already settled transactions occupy sequences 1 through 29 in admission order despite their different observed completion order. Operations 31 and 30 follow in completion order. Every server page must equal the Rust Wire reply byte for byte, including acknowledgement counters. The test restores missing market and LP commitments only in detached offline records. Those records must exactly equal the uninterrupted replay. The observed market at each decision and LP position before and after each of nine command kinds provide separate checks.
6. Six disposable copies separately change the old tip, final tip, first C12 owner status, last settlement ID, first private archive response and post-acknowledgement pending response. Each must fail at the expected native check. [The local report checker](attest.py) compares the three manifests, all their output files, the frozen projects, scenario helpers and exact counts. [Nine controls](controls.py) alter report copies and recalculate their file checksums. The expected content checks must still reject them.

## Reproduction on a private host

Use the three [pinned releases and helpers](pins.json), their recorded paths and the two ledger fixtures installed by the scenario. The C13 KEEP build was verified at the C12 project path during preparation. The older source has since been restored at that location. The checker compares the original C13 project receipt by relative path against its separately frozen copy under `target/src-upgrade1213`. Both C13 input sets must match for Rust sources, workflows, the [build script](../../target/src-upgrade1213/build.rs), Cargo files and toolchain. The [original KEEP verification](../../target/verify-upgrade1213.log) documents the build-time check.

Review the linked scripts and [verification plan](proof/verification.toml) first. Use CDK RSX 0.1.5, the pinned Rust toolchain, Node 24, Python 3.11+, Java 21, PocketIC 16.1.0 and TLA+ 1.7.4. Set `TLC_JAR` and `POCKET_IC_BIN` to verified local files. The pool tests and imported sibling services need their locked dependencies. The ledger Wasm, Cargo and npm inputs must be available locally.

```sh
set -eu
mkdir -p target
run=$(mktemp -d "$PWD/target/check.XXXXXXXX")
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$run/design"
npm ci --offline --ignore-scripts --no-audit --no-fund
python3 -I -B check.py >"$run/progress.log"
export RANGESWAP_TRANSACTION_EVIDENCE=$(sed -n 's/^Completed //p' "$run/progress.log")
python3 -I -B attest.py
python3 -I -B controls.py
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$run/checked"
```

## Boundaries

Only the Rechain history tips are independently certified. The private exports, state counters, owner queries and fixture ledgers are observations on a trusted local replica. The server checkpoint must match a separately held old certificate. ACKs and scan progress are external to Rechain. The test uses known acknowledgement inputs and reconstructs the expected response state. A history-only restoration would require a separate consumer checkpoint to avoid redelivery. No payment is replayed.

The two Rust projections share the same application reducer. The scope covers the exact local workloads and a harness limit of 65,536 records. It provides no production capacity estimate, remote archive routing, ledger certification, complete Store recovery or proof for unrelated releases. The vault key lives only in the fixture process. The private workspace holds temporary ciphertext and mode-0600 plaintext exchange files and is removed on success or handled failure. Forced termination can interrupt cleanup. The saved reports contain counts and digests without wallet data, transaction replies, raw records or certificates.
