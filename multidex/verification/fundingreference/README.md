# Original funding and withdrawal rules, F-03 and F-04

The [offline replay](replay.py) checks the accounting rules from the original MULTI/DEX at commit `087d668bfece20ccdc0646e284c55848b8d407ec`. These observations describe the original service. The [local RSX exchange](../../exchange/README.md) instead credits unique paid ICRC blocks and pays out through test ledgers.

## Lost claim reply

The original Bridge keeps confirmed and acknowledged quantities. The DEX keeps a separate cumulative quantity already credited. The original source calls this `creditedSeq`. All values here are whole units. The [recorded rows](replay.json) use integer E8 atoms.

| Step | Bridge confirmed | Bridge acknowledged | DEX credited | Units reserved for deposits | Lifetime charge |
|---|---:|---:|---:|---:|---:|
| Admit seven and repeat admission | 0 | 0 | 0 | 7 | 7 |
| Credit seven and lose the reply | 7 | 0 | 7 | 0 | 7 |
| Confirm another three with two pending | 10 | 0 | 7 | 5 | 12 |
| Retry for ten with pending hint two | 10 | 10 | 10 | 2 | 12 |
| Replay the same message and an older one | 10 | 10 | 10 | 2 | 12 |
| Confirm and claim the last two | 12 | 12 | 12 | 0 | 12 |

Only three new units enter the wallet on retry. The journal and customer event deltas are 7, 3 and 2. A message naming sequence 14 with amount 3 when only 10 have been credited implies four new units. The original refuses the divergence and leaves every observed accounting field unchanged. Zero and oversized inputs are rejected before replay.

## Which units a claim may spend

The original charges a play allowance at deposit admission. A claim can consume reserved units without a second charge. It must leave the named pending amount reserved, up to the total reservation. Excess units must fit the remaining allowance at current prices.

- With two pending units and no confirmed reservation, a legacy claim of three at price one fails with one allowance unit left. It succeeds with three left and preserves both pending units. When the mark rises to 19, both pending units still settle at no additional charge.
- A hint larger than the reservation fences all reserved units. An omitted hint fences none. In the legacy fixture, omission lets a claim consume the two pending units and the later claim then fails the cap. The examined Bridge call supplies the pending amount explicitly. The direct calls with missing and excessive hints illustrate why this distinction matters.
- With four units reserved, two pending and a current mark of two, a four-unit claim needs four more allowance units. The test refuses a mark one nanosecond past the five-minute limit and a mark pending confirmation. It accepts a mark exactly at that age and leaves the last two reserved. These can still be claimed under a stale mark.
- A one-atom excess at price 1.00000001 requires two allowance atoms. An unbound play account cannot reserve a deposit.

## Available funds

Both original withdrawal fixtures start with a wallet of ten and a staged-order hold of four. The play account rejects ten and six plus one atom, then debits six once. The repeated six fails. Releasing the hold makes the final four available. Debits do not refill the lifetime deposit allowance. Under the original production setting the withdrawal interlock refuses every attempt, including the free amount and the final amount after unlocking. No ledger transfer exists in that original path.

## Scope of the replay

The runner reads committed blobs from a local Git clone. It uses the original Accounts, AMM, Fixed, SafeMath and Types modules intact. The saved report lists the exact actor, Bridge and wallet mixin line ranges, source digests, compiler version, core package digest, fixture and runner digests, interpreter output digest and individual observations.

The [fixture](fixture.mo.in) runs synchronous functions extracted from the actor. It removes the actor-only qualifiers and substitutes a direct local call for the Bridge await. It withholds one acknowledgement after the credit commits. The fixture supplies a single authenticated principal, an open season, an email bucket, deterministic clock, pool marks, pending jump flags and an in-memory event sink. It changes the test cap to exercise both sides of the allowance decision. The production fixture starts from a funded balance. The Bridge columns track the scripted claim path only. Other cases directly exercise the DEX entry points.

The first run checks 45 observations across eight scenarios, including every journal and event delta. Each of ten deliberate mutations then runs in its own temporary interpreter process. A compiler failure, trap or missing observation fails the check. Each faulty rule must produce the specified different field in its designated row.

The replay omits caller validation, season sealing, initialization, preregistration promotion, badges, version changes, archive persistence, asynchronous scheduling and actual ledger calls. It does not show that a Bridge request was delivered on ICP, establish a general proof over all interleavings or qualify a deployed canister.

## Reproduce locally

Use the original checkout at `/tmp/public-multidex`, Python 3.10+ and the local [Motoko cache](../../reference/README.md) with moc 1.9.0 and core 2.5.0. From the workspace root run

```sh
python3 -B verification/fundingreference/replay.py --check
```

Set `MOC` and `MOTOKO_CORE` to alternate cached paths if necessary. The latter must point at the core source directory. Use `--upstream` for another local clone containing the pinned revision. Missing prerequisites stop the check. The runner has no install or deploy step.
