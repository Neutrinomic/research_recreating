# RangeSwap arithmetic and SDK induction checks

The payout and vault proofs apply to mathematical models. The integer examples provide reference values for [Rust AMM tests](src/amm.rs). For the current pool C15, registry V7, receiver V5 and catalog V2, see the [installed scenarios](services/journeys15/README.md) and [ICPSwap comparison](../info/index.html#comparison). The [verification overview](../info/index.html#verification) explains the limits of each result.

## One payout

[The payout model](math/Payout.smt2) covers one assigned payment in a single token, such as a partial-fill refund or an LP withdrawal. Z3 4.15.4 discharged all 12 obligations from `cdk-rsx model induct --target portable`. The induction ranges over arbitrary nonnegative integer amounts and fees and arbitrary finite event sequences.

Each gross amount equals the sum of its still-reserved amount, its credit to unused funds, its confirmed wallet receipt and its charged ledger fee. Above the fee, the pool reserves the entire gross amount immediately. At or below the fee, the pool credits the entire amount to unused funds and makes no ledger call. The model permits one dispatch. Replayed events cannot move a settled balance.

The [A4 and A8 example](../SPEC.md#additional-boundary-cases) exercises the following histories from an initial reservation of 985 with fee 2.

| Events | Pool outcome |
|---|---|
| Send, ledger accepts, timeout, matching evidence twice | Hold 985 during uncertainty. Record net 983 and fee 2 exactly once |
| Send, timeout, ledger rejects, matching evidence twice | Hold 985 during uncertainty. Restore 985 to unused funds exactly once |

Additional witnesses cover an amount equal to the fee and a zero-fee ledger. The deliberate fault releases funds at timeout. Z3 refuted invariant preservation because a payment could become spendable while its ledger outcome was pending.

The model assumes one immutable obligation, one ledger verdict, a fixed fee and honest evidence matching the transfer. It abstracts the AMM, machine integer widths, identity and ledger transport. Progress depends on workers and final evidence. The [C14 → C15 replay](services/collector15/replay.html) illustrates one implemented recovery path. The proof alone cannot establish that the code checks every receipt correctly or that every payment will finish.

## Shared vault

The [vault induction](math/Vault.smt2) passed all 13 checks from the portable runner, including five reachable paths. The [evidence](evidence/vault.json) records the positive obligations and the deliberate fault. The model starts with one token, two owners, pool capital, unused credit and a locked input greater than its fee. Allow any integer fill from zero through all the input, one independent withdrawal and repeated spends from each owner's credit. Ledger execution and local confirmation are separate.

The proof tracks two totals and the ownership of each amount. Opening funds equal current physical cash plus wallet receipts and charged fees. Physical cash plus payments that the ledger has made but the pool still reserves equal current inventory, available balances, locked input and reservations. Ada can spend old credit, dust and released funds. Bo can spend only the portion of his original credit still available after his withdrawal. These properties hold over arbitrary nonnegative opening amounts and any finite sequence of modeled events.

In the control a competing spend takes one atom from a reserved refund of 985. Both totals still balance. The guard change breaks invariant preservation, and a separate path from the initial state reaches the exact failure with 984 still held. This is why a balance comparison alone cannot establish that the trader's refund is intact.

The model assumes atomic local steps, a fixed fee, honest final evidence and immutable peer decisions. It abstracts the output asset, request authentication, dispatch, delivery scheduling, per-ledger semantics and machine integer widths.

## Independent integer examples

The [oracle](tools/check_vectors.py) derives fixed-point tick constants using integer bounds and evaluates deltas as exact fractions. It runs 14 swap simulations across both directions, including empty bitmap words, a gap between ranges, capacity exhaustion, dust and zero output. It checks selected inverse tick intervals, Q128 growth, protocol rounding, two isolated overflow fallback examples and the difference between one burn and two half burns.

The Python check compares its results with the [saved vectors](evidence/vectors.json). Separately, the [Rust tests](src/amm.rs) check selected values. For example, `a3_exact_inputs_match_the_saved_vectors` checks both directions for 1,000 input atoms, a fee of 3 and gross output of 996. It also checks the ending price, tick and fee growth.

One setup detail changes the expected trade. At tick 0 the seeded liquidity of 1,000,000 needs 2,996 atoms per asset. A fresh mint with those two desired amounts creates 1,000,215 liquidity. Use the direct seed for A3 and a separate mint for A5. These examples do not cover every tick, fee or supported machine value.

## SDK reference checks

The runner uses all 14 SMT-LIB files exported by CDK RSX 0.1.5. Shared definitions are inputs to their corresponding proof, so the file count differs from the number of checks. These establish properties of the SDK reference systems independently of RangeSwap.

| SDK models and libraries | Verified results |
|---|---|
| OwnerCollections, Ledger, Ordered, claims | 30 laws, 16 reachable examples, 25 detected mutations |
| HistoryPoint, HistoryLedger | 2 inductive proofs and 10 detected faults, including omission of a valid transfer amount |
| Escrow, Settlement, IndexedOwner, Custody | 5 positive induction scenarios and 21 expected refutations |
| OwnerIndex, OwnerIndexContract with IndexedOwner | 13 obligations including exact admission, refusal and clearing |
| Window | 3 suffix obligations, 1 reachable case and 1 counterexample for dropping the wrong entry |
| notices | 20 obligations including an append, a refusal and a second append |

## Reproduce

From `rangeswap/` in a new checkout, the [vector comparison](tools/check_vectors.py) needs only Python 3.11+ and its standard library. The command exits on a mismatch. Add `--emit` to print candidate data for review.

```sh
python3 -I -B tools/check_vectors.py
```

For the [payout and SDK checker](tools/check_arithmetic.py) and [vault checker](tools/check_vault.py), also put CDK RSX CLI 0.1.5 and the 64-bit Z3 4.15.4 executable on `PATH`.

```sh
python3 -B tools/check_arithmetic.py
python3 -I -B tools/check_vault.py
```

The vault checker prints its fresh summary path under `target/vault-*`. The payout and SDK checker creates a fresh `target/arithmetic-*` directory. It verifies the hashes of the exported SDK scripts and SMT inventory before running the reference suites. Open the printed `summary.json` and the adjacent `payout/result.json` and `fault/result.json` for the individual queries, witnesses and counterexample. A successful rerun requires the expected deliberate failures as well as the positive proofs.

For C15 native tests, [assemble the current crates](README.md#start-from-a-checkout) first. Running Cargo directly in `rangeswap/` exercises C14. The [installed C15 campaign](README.md#recheck-c15-in-the-prepared-workspace) uses separately staged images and a prepared local workspace.
