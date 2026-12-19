# Upstream behavior baseline

The subject is [DFINITY public-multidex at 087d668](https://github.com/dfinity/public-multidex/tree/087d668bfece20ccdc0646e284c55848b8d407ec), version 1.81.0. Use this evidence to check the trading, margin and liquidity rules in [the specification](../MULTIDEX.md). The RSX service needs separate tests against these outcomes.

## Replay

For a local replay with populated caches, use `python3 -B reference/run.py --offline`. This reads the pinned commit from the local clone in `/tmp/public-multidex`. The interpreter comes from the Mops cache under `$XDG_CACHE_HOME/mops` or `~/.cache/mops`. The runner checks each dependency file against the original lock, copies only those files to a temporary directory, runs the Motoko tests with moc 1.9.0 and requests offline installation from the npm cache. Missing cached inputs stop the run. The frontend build uses synthetic canister IDs. The recorded Mops results remain unchanged.

From the workspace root, with the original Git clone in `/tmp/public-multidex`, run

```sh
python3 reference/run.py
```

Use `--source /path/to/clone` for another checkout containing the same commit. The runner exports the pinned commit to a temporary directory. Local edits in the original clone stay out of the run. It requires Python 3.10+, Git, tar, Node.js and npm. The recording used Node 24.22.3 and npm 11.19.1. The setup downloads missing packages and compilers. It uses the pinned Mops CLI 2.19.2 from PATH when available, otherwise installs it under the temporary directory. Mops checks the upstream lockfile and selects moc 1.9.0. The frontend uses `npm ci --ignore-scripts`. No identity, application credentials, live venue, deployment or canister installation is required. The smoke harness uses a loopback stub.

The default command checks the recorded [suite results](results.json) and regenerates [the economic vectors](economics.json) for a byte comparison. A different host Node or npm version produces a notice. A changed suite inventory, failing test, different compiler, changed assertion count, missing build stamp or changed fixture fails the replay. Use `--record` only when intentionally refreshing the evidence. It replaces both JSON files after a successful run.

## What ran

- All 25 upstream Motoko unit files ran in the interpreter.
- All eight upstream Node test files passed. Their 2,052 checks include display integrity, environment selection, confirmation protocol, source configuration, event encoding, client verification and the smoke harness. Several suites check source text. The chat tests use a scripted model.
- The upstream Vite build emitted version 1.81.0 and three synthetic role IDs. The runner checks the frontend and backend ID stamps in the built pages. It discards the bundle.
- The Motoko fixture driver produced 43 reference outcomes. The JSON stores money, marks, quantities, fractions and signed amounts as decimal strings at scale 100,000,000. Fee levels and basis points are unscaled integers.

## Interpreting the economic vectors

[The generator](vectors.py) injects input literals and the pinned actor's [fee ladder](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L1217-L1218), [fee computation](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L7375-L7386) and [fee destinations](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L7397-L7412) into [a temporary Motoko driver](Fixture.mo.in). The three actor constants become local constants. The driver supplies deterministic principals, wallet balances and earned levels. The original matching, account, book, borrowing and vault modules run directly.

| Group | Cases | What the expected values mean |
| --- | ---: | --- |
| `spot` | 21 | A single maker owns all entered rows on the side opposite the SOL taker. Unfilled maker quantities follow input order. Zero can mean filled or cancelled. Trade records preserve execution order. `price` is the taker's limit or the absolute market cap or floor. `slippage` applies only to market and fill-or-kill cases. Fees are per party. Vault and treasury fields are cumulative quote credits from the fills. |
| `margin` | 11 | `BorrowEngine` scores the financed fill, with an explicit reference mark and worst execution price. `unbounded` means this one margin inequality imposes no upper size bound. Health room uses the base token as the asset to borrow. Expected loss is the per-loan `VaultMath` provision before netting insurance. |
| `vault` | 6 | `VaultLock` computes the share cap, cash entitlement and lock remaining after the largest immediate exit. `VaultMath` computes the payout at that cap. The entitlement and the payout can differ because of rounding or arrears. |
| `deposit` | 5 | `VaultMath` evaluates one leg at a supplied midpoint weight and target, then mints against pre-deposit supply and NAV. The cases isolate the deposit curve and share formula. |

The worked trade records 1 SOL at 100. The taker finishes with 149.90 ICPUSD and 1 SOL. The maker finishes with 349.95 ICPUSD. Treasury and vault receive 0.075 each. The generator checks conservation of cash and SOL, fee totals, filled and remaining quantity, trade quantity totals and all-or-nothing outcomes.

These cases begin at the matcher or the calculation boundary. There is no AMM depth, other order reservation, price callback, controller, staged admission, account verification or archive in these fixtures. In particular, the unfunded maker is a pre-existing resting order. The runner does not exercise the upstream shell integration suites, a browser session or the RSX Wasm. Matching this baseline alone cannot establish production readiness.
