# R-10 · Lost replacement refusal through KEEP

This historical check covers root v11. The [v12 receipt](../replacements/API.md) now records outcomes on new requests. A migration cannot reconstruct old refusal terms. The [rehearsal](keep.mjs) upgrades a populated closure image to the pools image and repeats KEEP with the same pools image. It uses five independent PocketIC test ledgers and both generated Wire clients. The check explicitly expects a missing refusal record in these versions. **These historical images provide only partial R-10 evidence.**

## Reproduce

With the two retained builds, their local test dependencies and CDK RSX 0.1.5, run from the project root.

```sh
bash verification/replacement/rehearse.sh
python3 -B verification/replacement/check.py
```

Both local runs matched at 251 submissions each. The checker rejects six altered reports covering the scenario, submission count, baseline, changed Wasm, repeat KEEP decision and verification flag. The first command verifies a fresh report under `exchange/target`. The second checks the [retained report](keep.json) against the scenario and exact manifest and Wasm hashes. The local scenario exercises the old and new clients against the installed candidate. It never uses public ledger endpoints.

## What the receipt can establish

1. Alice has 15 ckUSDC outside a prepared 0.501 payout lock. Three open bids hold 4.004 each. Bo's 125 bids fill the 128-slot book. An additional bid under Alice's key 14 fails admission with code 7. It creates no record and changes no balance.
2. Alice replaces 11 with 21 at a cost of 20.02. The old bid is cancelled, but the new one cannot be funded. The response is `{code: 6, cancelled: true, placed: false}`. The fixture then submits a matching replacement of 12 with 22 and deliberately never fetches that reply. The two cancellations release exactly 8.008. Each advances the venue by one record. Key 13 and the payout remain intact. Bo's own order under 22 stays live.
3. Both clients recover the two cancellations after the schema change. They cannot recover the reasons the successors failed. Repeating the exact replacement returns `{code: 13, cancelled: false, placed: false}`. Adding 25 ckUSDC makes either bid affordable. Retrying still cannot reopen a cancelled parent or place a successor. Retrying the previously unadmitted bid 14 succeeds as order 129. The two closed parents move into the archive under their original IDs.
4. An independent pool creation can claim the lost successor key 22. Reusing the key for another replacement now yields conflict 10 and cannot cancel the still-live parent 13. A withdrawal under that pool key also conflicts. This illustrates the missing binding on the failed successor. A new customer instruction is required to create the pool.
5. The second KEEP preserves the original cancellations, the remaining orders, the new pool identity and the independent pending payout. A separate authorized payout executes once and credits 0.5 ckUSDC net of the 0.001 fee. Replays through either client do not move funds. Checks compare ledger blocks, supply, custody, liabilities, wallet balances, holds, locks and receipts.

## Limits of the legacy evidence

The [v11 source archive](../../results/pools-sources.tar.gz) contains the original maker method. It committed the cancellation separately. A closed order alone cannot distinguish a standalone cancellation from a failed replacement or recover the original error. The second refusal's exact code is intentionally unknown to the caller. The matching control shows one reachable reason.

[Root v12](../replacements/API.md) now records both decisions for new replacements. An exact retry returns that result. A conflicting request cannot use the spent successor key. These v11 traces still establish why the migration must preserve uncertainty for historical cases without receipts.
