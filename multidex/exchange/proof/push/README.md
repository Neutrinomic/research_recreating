# Prepare a direct ICRC-1 deposit before sending

[PreparedPush.tla](PreparedPush.tla) checks the exchange's proposed reservation and confirmation rules with the IC target and the SDK ICRCLedger and ICRules models. The fixture uses local token names and raw atoms. No funds move outside the model.

## Follow the money

1. Alice reserves a transfer record for 10,000 ckUSDC atoms, key 7, explicit fee 1,000, creation time 2 and expiry 3. Her exchange balance remains zero. Preparation binds her identity and instruction. A repeated preparation cannot take another row.
2. Alice's wallet independently calls ICRC-1 with her default source, the exchange's default destination and the original timestamp, fee and memo. The numeric memo 7 represents the fixed MDX1 encoding of key 7. Her ledger balance falls from 11,000 to zero. The exchange receives 10,000 on that ledger. The ledger burns 1,000. Repeating the exact dated transfer does not move additional funds.
3. Expiry stops a compliant wallet from starting a transfer. The exchange cannot cancel a prepared push because a valid transfer could already have landed. Confirmation still works after pausing, after expiry or when every transfer row has been assigned. A never-sent intent can therefore occupy a row indefinitely. The exchange cannot enforce a wallet's send deadline on a third-party ledger.
4. A replicated, authenticated read must match the configured ledger and zero-based block, asset, direct transfer operation, payer and recipient including their default subaccounts, amount, fee, exact creation time and key memo. Any spender disqualifies this direct payment. Commit the wallet credit and global consumption of the ledger/block pair in one IC message. A trap leaves both unchanged. A query returning after a concurrent successful claim cannot credit again.
5. Bob's earlier 100 ckBTC atom payment has fee 10 and a positive timestamp. It used the same numeric key on a different ledger. It can be recovered without a prepared record only while an ordinary transfer row is available. The first block on each ledger is zero. Both payments can be credited. Prior use of a block on its own ledger independently prevents reuse.

## What is checked

The strongest witness, NeverAfter, pays before expiry, then claims while expired and paused **after all four protected exit rows have been used**. The fixture has two ordinary rows, four distinct final withdrawal rows for two owners across two assets and one remaining confirmation position. Other work can consume the unused ordinary allocation. A second final withdrawal for a pair cannot consume the next pair's row. Exit operations represent row allocation only. They assume the owner's economic withdrawal checks have passed.

The model also checks conflicting and invalid requests, repeated preparation and payment, uncancellable sent and unsent intents, fallback at capacity, stale evidence, repeated claims, trap rollback and delayed results. Single-field probes test the acceptance predicate against altered evidence in each state with a ledger transaction. The pre-consumed block probe supplies a separate prior-use set without relying on the owner receipt. These faults can fail as soon as the real payment exists.

The [plan](../verification.toml) requires witnesses and targeted counterexamples. Run the project-wide design check from the exchange directory.

```sh
export TLC_JAR="$(realpath ../multidex/target/tools/tla2tools.jar)"
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only
```

[Entry points](../../src/lib.rs), [the transfer reducer](../../src/engine.rs), [the history gate](../../src/history.rs) and [evidence validation](../../src/evidence.rs) need separate implementation tests. This is a reduced transfer-table model. It assumes adequate ordinary history space for the initial two rows and protected space for the four final exit allocations and one pending confirmation. It does not derive sizing for all combinations of recovery writes, external fees, storage failures, evidence availability or delivery delays. It abstracts the authenticated block read and excludes provider and decoder correctness, live ledgers, malicious wallets, and any guarantee of eventual completion.
