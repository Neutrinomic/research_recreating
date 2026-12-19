# Paired swap rollback on local PocketIC

The [scenario](../paired-trap.mjs) exercises one synchronous operation 28 against the [paired swap rules](CONTRACT.md). It starts with the [existing full book](../direct-trap.mjs) and its [local ledger fixture](../route-trap.mjs). Alice and Bo use test principals. The five independent ledger instances hold valueless units.

## What the probe checks

Bo bids for 2 ckSOL at 100.10 and asks 99.90 for 2 ICP. Alice already has an unrelated ICP bid holding 20,020,000 ckUSDC atoms. The three resting orders and 125 killed direct orders occupy all 128 slots. Each two-ticket attempt must compact this book before it can commit.

Alice authorizes up to 2 ckSOL. Her absolute and proportional minimum outputs are both one atom. The full ICP ask costs 199,800,000 quote atoms plus a 199,800 fee. To fund exactly 199,999,800, the minimum sale gross is 200,199,999. The final gross atom of a full 2 ckSOL sale would also raise the taker fee by one, yielding no additional net proceeds.

| Leg | Quantity in native atoms | Gross ckUSDC atoms | Taker fee | Maker fee |
|---|---:|---:|---:|---:|
| Sell ckSOL | 1,999,999,991 | 200,199,999 | 200,199 | 100,099 |
| Buy ICP | 200,000,000 | 199,800,000 | 199,800 | 99,900 |

Alice keeps nine ckSOL atoms. Bo's remaining bid has zero executable gross, so cancellation must release the entire remaining hold. The expected total fee is 599,998 quote atoms. For the killed case Alice raises the absolute minimum to 200,000,001 ICP atoms. Both tickets must close with zero executed quantity and no fee.

## Six interruption points

The [runner](rollback.py) inserts these guarded traps into a temporary copy of three Rust files. The sale and purchase checks run on private projections. The archive and receipt checks exercise writes during reducer application. The last two run after successful Rechain dispatch, before the IC message returns.

| Sale key | Required diagnostic | Observed point |
|---:|---|---|
| 41 | `LOCAL_PAIRED_COMPACTED` | Both order archive indexes contain 125 retired entries |
| 43 | `LOCAL_PAIRED_SALE` | The first fill and its sale fee were projected |
| 45 | `LOCAL_PAIRED_PURCHASE` | Both fills and the purchase fee were projected |
| 47 | `LOCAL_PAIRED_RECEIPT` | The private receipt points to the second fill |
| 49 | `LOCAL_PAIRED_COMMITTED` | Rechain returned success with two fills and 599,998 fee atoms |
| 51 | `LOCAL_PAIRED_KILLED` | Rechain returned success for the killed pair with zero fills and fees |

The test requires the corresponding diagnostic on each rejection. After every interrupted update it checks both account snapshots, active and archived orders, all 125 direct receipts, absence of paired receipts and both ticket keys, fill histories, revision, reserves, external balances, supplies and the five ledger histories. Ingress time is excluded from the snapshot comparison.

The runner restores the original sources in the same scratch directory for a compiler-compatible KEEP. The clean rebuild must read the pre-trap state and settle the original request at key 49 once. Separate fresh installations of the actual candidate check the paid and killed outcomes individually on the same initial book. Each control must archive exactly 125 tickets, record one pair, advance the revision once and preserve all five ledger histories. An exact retry and a changed minimum must leave the final state unchanged.

## Reproduce locally

Use the [exchange prerequisites](../../exchange/README.md), including the matching CDK RSX CLI, offline Rust dependencies, PocketIC, Node dependencies in `exchange/test/node_modules`, `didc` and the pinned ICRC fixture cache. Start with `exchange/artifacts/paired/exchange.manifest.json` and the corresponding source tree. Set `POCKET_IC_BIN` if `pocket-ic` is absent from PATH.

```sh
python3 -B verification/paired/rollback.py
python3 -B verification/paired/rollback.py --check results/paired-rollback.json
```

The first command creates a new directory under `exchange/target`, builds the instrumented and restored images offline, runs all three local scenarios and writes the verified bundle to the printed run directory and `results/paired-rollback.json`. Use `--output /tmp/paired-rollback.json` for a separate result. To repeat the scenarios with existing scratch builds, pass `--reuse` followed by the printed fixture directory. The runner checks source digests, the exact instrumentation, wire schema and Wasm identities before and after the rehearsals.

The second command checks the retained bundle against current inputs, the candidate manifest and Wasm, the three receipts and the measured control summaries. It needs no scratch directory. It does not rebuild, execute tests or authenticate a third party's report. The evidence covers these message boundaries and this local fixture only. It cannot establish arbitrary callback behavior, deployment security or general implementation correspondence.
