# Matched quote, payout and liquidity checks

[Seven planned observations](plan.md) matched across ICPSwap 5975bb2 and RangeSwap C15 on disposable local PocketIC. In [one run](local-8f1fbwir/AB/run.log) the original pool ran first. In the [repeat](local-8f1fbwir/BA/run.log) the rewrite ran first. Each exercised the same sequence on fresh pools with distinct ledger fixtures and submitted 404 simulator ticks in total. See the [compact summary](evidence.json) and [full checkpoints](local-8f1fbwir/results.json).

| Observation | Both installed pools |
|---|---|
| J6 quote | A 4,000-unit input quoted 2,999 output. The quote left the observed state unchanged. |
| J7 minimum refusal | A minimum of 3,000 refused the trade without changing observed state. |
| J4 fee refusal | A withdrawal quoting a fee of three refused when the fee was two. Observed state stayed unchanged. |
| J7 partial trade | The 2,999 minimum allowed 3,020 input to be spent, including 10 in trading fees. The unused 980 stayed available out of the 4,000 offered. |
| J4 withdrawal | One token1 ledger entry reduced the vault by 1,000. The owner subaccount received 998 and the default wallet did not change. |
| J10 LP income | The realized income was nine. After the protocol share, the LP claimed eight gross and received six on token0. |
| J11 LP close | The remaining principal paid 6,009 gross and 6,007 net on token0. The position left the owner's list. |

The initial position used 3,000 units of each asset, giving 1,001,550 liquidity between ticks −60 and 60. The prices and amounts in this case depend on that initial liquidity. [The scenario](steps.mjs) computes both Q96 boundaries from integer powers and square roots. The trade consumed the entire funded range and passed through an empty interval to the low price limit. Both pools ended at tick −887272. Q128 growth truncation left nine realized fee atoms. Each token ledger charges two units per transfer.

At every checkpoint the observer compared the price, tick, active liquidity, unused balances, owner position count, default wallets, one selected subaccount, allowances, physical vaults and ledger lengths. In the full result, values contains the owner's default balance, pool vault and allowance in that order for token0, then token1. The repeated cases share one owner and a fixed-price initial market. Observations establish these terminal balances only. They leave intermediate spendability, alternative timing, recovery and large workloads untested.

## Recheck

Review [verify.py](verify.py), then run the saved receipt comparison locally from this directory.

```sh
python3 -IB verify.py
```

For fresh disposable installations, inspect [run.py](run.py), the [shared setup](../../../rangeswap/test/compare.mjs), its imported helpers and [the scenario suffix](steps.mjs) first. Use the same prepared host paths and [reviewed Motoko build](../../../rangeswap/evidence/COMPARISON.md). The launcher checks prior file hashes and runs the CLI inside a network namespace with only a private temporary directory and the fresh output directory writable. Its read-only mount overlays the historical scenario path with the [combined scenario](local-8f1fbwir/scenario.mjs) in the private namespace. The original workspace scripts stay unchanged. No upstream shell script or bundled binary runs.

```sh
python3 -IB run.py
python3 -IB verify.py local-8f1fbwir
```

Replace the example directory in the final command with the new batch path printed by the launcher. New receipts retain the same expected outcomes and their own report digests.
