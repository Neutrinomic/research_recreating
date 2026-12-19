# Paired direct-credit swaps on local PocketIC

The completed run used ICPSwap 5975bb2 (A) and RangeSwap C15 (B). [The plan](plan.json) covers a single funded market and four traders. Each side completed 384 timed swaps with all replies accounted for. After each block both markets had the same price, tick, liquidity, individual credit balances, wallet holdings, physical pool balances and allowances. The test checks each original gross output and each settled C15 receipt against integer arithmetic. It excludes funding, withdrawals, quoting and payload preparation.

| Staged calls | Prior swaps | A → B completed/s | A → B p50 ms | A → B p95 ms | A → B million pool cycles/swap |
|---:|---:|---:|---:|---:|---:|
| 1 | 8 | 20.77 → 202.30 | 47.10 → 4.79 | 52.18 → 6.35 | 266.94 → 19.43 |
| 1 | 104 | 20.30 → 187.53 | 48.48 → 4.92 | 53.65 → 7.03 | 267.52 → 20.29 |
| 4 | 8 | 21.37 → 208.18 | 179.93 → 13.86 | 186.76 → 19.18 | 265.90 → 17.81 |
| 4 | 104 | 20.46 → 177.05 | 187.48 → 17.11 | 197.98 → 22.34 | 266.46 → 18.66 |

[Summary and ranges](summary.json) give medians across three paired repetitions of 32 timed swaps per cell. [Checkpoint changes](growth.json) compare late and early windows within each repetition. C15 cycles per swap increased 4.39% and 4.77% at widths 1 and 4 respectively. The original's changes fell below the 1% reporting threshold. Timing changes with history were inconclusive for both. After 136 swaps total reported pool memory was 12,181,831 bytes on A and 35,494,669 bytes on B. The two checkpoints also differ in price and fee history.

## Measurement boundaries

Each pair starts fresh. Width four submits one update per owner before awaiting replies in submission order. A new wave starts when all replies to the previous wave have arrived. Zero backlog means that every timed request had an observed completion when the window ended. It says nothing about internal maintenance queues or sustained capacity. The host clock includes simulator overhead, waiting, response decoding and shared-host scheduling. The p95 is the 31st ordered latency out of 32 in each repetition. See [ticket times and the CLI receipts](measure-b/).

Pool cycles include five simulated seconds and 16 ticks of drain, outside reply timing. A calibrated status-probe charge is subtracted from each window. Raw and adjusted numbers are retained. The accounting excludes ledger and observer canisters. There is no network or signer in this test. Increasing prior trades by 96 in a single pool does not measure large live tables, rollover or sustained offered load. C11 stays unscored.

## Excluded probes

- [First smoke](smoke-a/) staged several increasing request IDs from the same owner. C15 returned code 3 on one request. The service treats lower unseen IDs as retired once a higher ID is accepted. Clients should serialize submissions per owner. The [four-owner smoke](smoke-b/) passed both widths.
- [Version 2](measure-a/) stopped when A returned 96 against a one-step formula predicting 98. [A separate diagnostic](boundary-a/width1-r0/data.json) confirmed that both pools returned 96 on trade nine. The first step reaches the tick-zero bitmap boundary with one input atom, one fee atom and zero output. The remaining 98 atoms pay another fee atom and yield 96. This makes outputs order-dependent within a wave. Version 3 starts with two token0 waves to keep all later swaps below that boundary. The original sample sizes and checks remain in force.
- [Version 3](measure-b/) contains every timed repetition for the table. The other folders contribute no timed samples.

## Recheck locally

From this directory, the first command verifies the saved CLI receipts and raw captures, reproduces both summaries, and rejects 36 altered records in memory. It needs Python 3.12 and the comparison tree. The next three commands are for a fresh offline replay after source and dependency review.

```sh
python3 -IB growth.py measure-b
python3 -IB run.py measure replay1
python3 -IB growth.py measure-replay1
python3 -IB boundary.py replay1
```

Use a new alphanumeric suffix each time. The runner expects the local tools, pinned modules and C15 image recorded in [the input digest list](measure-b/pins.json). Set `ICPSWAP_POOL_WASM` to the reviewed relative-path source build if its temporary path has changed. Only the exact digest is accepted. The runner mounts the prepared adapter read-only in a fresh Bubblewrap network namespace with a private temporary directory. It does not execute upstream scripts. Timing varies, and a fresh run saves its summaries inside its own directory.
