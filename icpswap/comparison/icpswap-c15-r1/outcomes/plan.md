# Matched business outcomes · local ICPSwap 5975bb2 and RangeSwap C15

One independent fresh pair per repetition, two repetitions with the side exercised first reversed. No timing claims. Use the same seed as the historical comparison, two ICRC-2 fixtures per side with fee 2, one position [-60, 60), desired 3,000 each, initial Q96 price 1, pool fee 3,000 ppm, and unused credit 6,000 per asset. Token amounts use integer atoms. Verify each result against independent rules and against the other pool. Count each case once across repetitions.

| Case | Expected observations |
|---|---|
| J6 quote | A 4,000 token0 input can reach only the lower edge. Price interval arithmetic gives 2,999 token1 gross. |
| J7 minimum refusal | A minimum of 3,000 refuses without changing market, credits, wallet, allowances, vault balances or ledger length. |
| J4 fee refusal | A token1 withdrawal to a subaccount at fee 3 refuses with the same preservation checks. |
| J7 partial trade | A minimum of 2,999 accepts a trade consuming 3,020 token0 including fee 10, crediting 2,999 token1 and leaving zero active liquidity. Use explicit partial consent in C15. |
| J4 subaccount | Withdraw 1,000 gross token1. Credit and vault fall by 1,000. The owner subaccount rises by 998 with no default-wallet payout. |
| J10 LP income | Q128 fee growth realizes nine atoms before the protocol share. Claim eight gross token0 and receive six net. |
| J11 LP close | Burn all 1,001,550 liquidity. One-sided principal pays 6,009 gross token0, 6,007 net. Check removal from ownership list. |

Observe final balances after worker drain and check vault debits, recipient, gross, fee, block count and the unchanged other asset. Any divergent observable state is retained for interpretation. No source changes. The test copies only the reviewed setup and inspection functions from rangeswap/test/compare.mjs, mounts an isolated adapter over that path, and extends the original's Candid service only for the specified user calls. No public network or real funds.
