# Protocol fees and claim history on C15

**The pool now shows how much it credited the fee receiver, even after that receiver spends or withdraws the credit.** In the [registered upgrade](target/batch-w2554njy/checks/keep/claims.json), two earlier collections credited 22 and 10 atoms. Seven atoms of the first token were reserved for withdrawal when the pool and registry upgraded. The original owner resumed it, paid a three-atom fee and received four atoms at ledger block 6. The public log still shows the original gross credits. No second payment occurred.

This is local evidence for [J19 and J21](../../../SPEC.md). The [design](DESIGN.md) compares the original ICPSwap methods with the [pool projection](overlay/src/book/claims.rs), [collection commit](overlay/src/book/lp.rs) and [upgrade](overlay/src/book/upgrade/rebuild.rs). The pool's seven-day rule remains an eligibility check. The separate [V5 receiver](../fees-v5/README.md) or an explicit trigger initiates collection. The [historical matrix](../../../PARITY.md) remains at its original builds.

## Use the public reads

Supply the generated C15 Wire bindings, a query function bound to the pool, its creation number and the two ledger principals in canonical pool order. Principal arguments are byte arrays. A private wallet or controller key is unnecessary. The reader validates these identities even on continuation pages.

```js
import {createClaimReader} from './client.mjs';
import {icpswapViews} from './icpswap.mjs';

const options = {pool, creation, ledger0, ledger1, wire, query};
const reader = createClaimReader(options);
const snapshot = await reader.state();
const first = await reader.page({limit: 16});
const second = first.next && await reader.page({cursor: first.next, limit: 16});

const original = icpswapViews(options);
const {ok} = await original.getTokenAmountState();
const {lines, next, unindexedRecords} = await original.getClaimLog();
```

- **Current amounts** come from one `token_amount_state` query. Read `inventory0`, `inventory1`, `protocol0`, `protocol1`, `receiver` and `last_collection_ns` together. The adapter returns the original Nat fields as BigInts and the receiver as principal text.
- **Claim pages** use `claim_log`. Reuse the same reader and pass its previous `next` object unchanged. `high` stays fixed through the scan. A fresh request sees later credits. `totals` is cumulative through this page. Never add cumulative totals from consecutive pages. The adapter returns the source's JSON field names, atom amounts and whole-second timestamps as decimal strings, with bounded continuation instead of an unbounded array. The underlying canister uses IC Wire.
- **Coverage matters.** `next === null` ends the visible suffix. `complete` also requires no missing prefix. If `coverage` is `legacy-gap`, explain that the older actions were outside the upgrade replay budget and label totals as partial. `unindexed_records` counts all earlier decisions, not the number of earlier claims. The prior timestamp cannot recover their amounts.
- **Authorization stays separate.** A public row reveals only its sequence, gross pair and time. Public metadata identifies the pool, its ledgers and the receiver. Individual balances, ledger legs, private history and debug entries remain protected. An ordinary query assumes a trustworthy response. The [controller rehearsal](history.mjs) verifies certified history independently.

## Results on local PocketIC

The [25-check report](target/batch-w2554njy/checks/report.json) records 67 inputs and six installed scenarios. Each market uses its own registry, two ICRC fixtures, a liquidity provider, a trader, a receiver and an independent trigger. [The financial assertions](fixture.mjs) derive income from Q128 fee growth and compare LP transfers, inventory movements, receiver credits and actual ledger balances. The tests include both one-sided amounts, a fee hold, early and repeated attempts, retirement while blocked, and an append during a paged read.

| Installed path | Certified action counts at each observation | Total claims | Public rows | Gross pair visible |
| --- | --- | ---: | ---: | --- |
| [Fresh C15, then C15 again](target/batch-w2554njy/checks/fresh/claims.json) | 180, 180, 194 | 18 | 18 | 187, 170 |
| [Refused C15 downgrade](target/batch-w2554njy/checks/rollback/claims.json) | 34, 54 | 4 | 4 | 33, 30 |
| [C14 → C15](target/batch-w2554njy/checks/keep/claims.json) | 38, 38, 61 | 4 | 4 | 33, 30 |
| [C13 → C14 → C15](target/batch-w2554njy/checks/linked/claims.json) | 40, 40, 63 | 4 | 4 | 33, 30 |
| [Last inline replay](target/batch-w2554njy/checks/edge/claims.json) | 256, 256, 279 | 4 | 4 | 33, 30 |
| [Longer prefix, then C15 again](target/batch-w2554njy/checks/gap/claims.json) | 257, 257, 278, 278, 292 | 5 | 3 | 22, 30 |

The last pool retained an explicit gap even after its second upgrade. [Offline replay](target/batch-w2554njy/checks/replay.log) reconstructed the full 44 and 40 atoms, including two earlier credits. Its sequence three is public sequence one. The two views overlap. The replay verified 3,075 records across 19 certified observations, including repeated prefixes. The checker used a trusted local root and time for each installation. It requires the complete history from genesis, each matching fixture observation and at most 262,144 records and 256 MiB per capture. Keep those test records private. Unavailable archives remain unresolved.

The upgrade paths used [registry V7](registry/README.md) after installing C15, with V6 first refusing the unknown deployment. V7 accepts the exact direct C14 image and a verified C13 enrollment through that image. Older C14 variants need their own successor builds. Registration requires a quiet pool between the two management reads. An early linked rehearsal observed a conflict while callbacks were settling. The final test waits for callback drain and checks the original revision before requesting registration. A failed downgrade preserved the pause and the newer state until an explicit resume.

## Checks and measurements

- [Claim history](proof/README.md) reached 176 bounded states and 11 witnesses. All 13 deliberate faults were detected. [Registry rotation](registry/README.md) reached 2,308 states and 14 witnesses with another 13 faults detected.
- [Integer checks](arithmetic.py) passed 20 obligations, 17 witnesses and 21 controls. The general interval model includes empty slices. [The API refinement](cursor.py) added 10 obligations, three witnesses and five controls, including the distinction between an initial read and a strict interior continuation. The installation tests rejected zero and terminal cursors.
- [The native pool suite](target/batch-w2554njy/checks/native.log) passed 120 tests in the standard run. Its one fixture-dependent test ran separately with the others in the [121-test rerun](target/legacy-ntd_ej73/native.log). That run generated three temporary prefixes using the earlier C14 local-fixtures image and tested them with the current C15 reducer. The [registry suite](registry/target/native.log) passed 59 tests. Three [additional restore probes](restore_tests.rs) checked the original tip, retained state and publication. The [reader](client.test.mjs) passed 12 tests.
- [Five other installations](regressions/README.md) checked wallet recovery, sparse activity, management batches, receiver automation and retired routes. V5 received nine net atoms after a timed claim of eleven. The [older 22-journey suite](target/suite-gB5mqjFo/test.log) rechecked the build-specific records and 263-method inventory. It is not a full rerun of every journey on C15.
- In the [matched measurements](profile/README.md), the combined snapshot took 415,232 instructions, down from 1,190,646 for two older calls. The average successful collection cost rose by 1,151.8 pool cycles, about 0.0094%. Background charges during simulated time jumps were 151,330,900 cycles higher across the measured windows. They do not determine a storage rate. Inspect the [interactive instruction view](profile/claim.html). The source attribution and stack detail are limited.

## Recheck

Only use the prepared local workspace, offline dependencies and local PocketIC. Review [the runner](run.py), [the staging tool](stage.py), [the registry builder](registry/stage.py), [the scenarios](scenario.mjs), [the replay harness](history.py) and [the stored checks](recheck.sh) before execution. Use the project's pinned compiler and CLI, Node 24, Python 3.11+, Java 21, the reviewed Z3 binary, `TLC_JAR`, `POCKET_IC_BIN` and the local PocketIC library path.

```sh
cd rangeswap/services/protocol-claims
bash recheck.sh
python3 -IB run.py
python3 -IB legacy.py
```

The first command after changing directories checks the stored [evidence](evidence.json), releases, model traces, measurements and 30 altered copies. The next two create new private local test directories. Pass the printed `batch-` path to `python3 -IB verify.py` and `python3 -IB test_verify.py`. The [offline replay](history.py) accepts `run` followed by ordered capture directories for one pool. Add `--controls` to check altered collection amounts and event hashes.

The repository root is the preserved C14 source. [Staging](stage.py) combines its sealed source snapshot with [the C15 changes](overlay/src) and verifies all 106 existing Wire methods plus the two queries. The [fresh and upgrade receipts](pins.json) refer to identical Wasm with distinct build manifests. [Registry V7](registry.json) preserves the 60 V6 methods. The checks do not qualify universal implementation correspondence, certify production safety, establish sustained capacity or authorize deployment.
