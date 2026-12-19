# T-03 maker protection in the original service

**Use eight decimal places to compare repricing intent.** Rounding exposure to six-decimal ckUSDC can change who may trade. Settlement, fees and holds still use the ledger's native atoms. This is a proposed eligibility rule for future custody work.

The [offline checker](replay.py) reads committed blobs from `/tmp/public-multidex` at `087d668bfece20ccdc0646e284c55848b8d407ec`. It compiles [a local fixture](fixture.mo.in) with the original OrderBook, MatchingEngine, Accounts, AMM, Fixed, SafeMath and Types modules. The actor fragments implement owner resolution, stamp storage and clearing, qualification, tier fees and the two maker filters. The adapter removes the actor-only `transient` qualifier on constants. Run from the repository root with cached moc 1.9.0, Core 2.5.0 and Z3 4.15.4.

```sh
python3 -B verification/shieldreference/replay.py --check
```

The [recorded result](replay.json) binds the sources, generated program, compiler version, Core tree, outputs and checker. No canister is installed. No network is needed.

## Qualification

Use native base quantity `q`, E8 price `p` and base decimals `d`. Divide `q × p` by `10^d` with full-width intermediate arithmetic. Round each remaining bid **up** separately. Add all remaining ask quantities first, then multiply by the mark and round **down** once. Include only that raw account's orders in the same market. Round the new limit value down. Exclude fees. Require a positive mark and positive resting value, new value at least `ceil(resting / 5)`, and price distance at most `floor(mark / 50)`. Stamp only after a wallet limit succeeds and the current level is four.

All 28 source qualification cases agreed with that E8 calculation across ckBTC, ckETH, ICP and ckSOL, for 112 comparisons of the same physical amounts. The first nine cases exercise the small integer examples in [the model](../makerprotection/MakerProtection.tla). Three of those use new orders worth less than one ckUSDC atom. Two larger examples also reverse the decision under E6 at a mark and new limit of 1.

| Resting exposure | New value | Source and proposed E8 | Using E6 |
|---|---:|---|---|
| Bid 250.00000004 | 50.00000001 | Qualifies | Fails |
| Asks 250.00000001 | 50.00000000 | Fails | Qualifies |

The five integer checks cover the threshold reductions, converting the admission bound to E8, bounded sums and rejecting exposure overflow. Each has a witness and a deliberate fault. With up to 128 tickets and a maximum new order of 10²⁸ quote atoms, bid values and ask quantities fit u128 in aggregate. The ask value at a later mark can exceed u128. If the divided result or combined exposure cannot fit, refuse the stamp. No admitted new order can equal one fifth of that exposure. These checks assume correct wide multiplication and division.

## Eligibility and clearing

The 16 stamp observations check strict post-dispatch protection, age 30 seconds inclusive, a one-nanosecond overrun, loss of level, and wallet versus market scope. Landing clears stamps at or before submission. Killing or cancelling clears the market and wallet stamps even if a newer stamp exists. Clearing does not revive an older wallet stamp.

The 14 matching runs check the selected counterparty, self-cancellation and fee conservation. Fresh protection uses the raw market stamp. Timeout excludes the AMM and uses the raw wallet stamp across markets. Pools share beneficiary and level with their owner, without inheriting the wallet stamp. Expired and protected offers are skipped before self-trade cancellation. Five modified Motoko runs each had to change a specific output row.

The fixture supplies levels, principal mappings, expiry flags and cash balances. It invokes the successful wallet placement branch directly. It omits admission, tier earning, margin lending, notices, treasury splitting, real-time scheduling and ICRC settlement. These results establish reference behavior only. The custody build has no L4 or pool authority.
