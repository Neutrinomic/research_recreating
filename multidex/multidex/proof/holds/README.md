# Two bids sharing a wallet

This bounded design checks the play branch of F-04 and the wallet portion of
R-01, R-02, R-03 and R-06 in [MULTIDEX.md](../../../MULTIDEX.md).
The buyer starts with 240 ICPUSD. Two 1 SOL bids at 101 and 102 reserve
101.101 and 102.102 including the L0 fee ceiling. At 100 per SOL, each fill
charges 100.100, pays the maker 99.950 and credits vault and treasury 0.075
each. All arithmetic here is exact in milli-ICPUSD and whole SOL.

`WalletSafety` checks each indexed hold against its order, the total against
the wallet, all credits and debits against independent expected amounts,
unique committed keys and full Rechain replay. Rechain prepares receipts
before checking available funds. A wallet refusal discards the proposed
receipt. IC commit also discards both owners and history on a fill trap.

Seven witnesses exercise the boundaries.

| Witness | Reachable outcome |
| --- | --- |
| NeverExact | Both staged, withdrawing 240 fails, then 36.797 drains exactly the free balance. |
| NeverShortBid | One 101.101 hold and a 50 withdrawal leave 88.899 free. The second bid fails. |
| NeverCancelRetry | Cancel the first of two bids, withdraw 50 and retry the original placement. The second hold survives alone. |
| NeverTwoFills | Withdraw 36.797 with both holds live, fill twice and replay a fill. Only 3.003 remains. |
| NeverDrawRetry | One cancellation, one fill and two distinct withdrawals survive a repeated withdrawal request. |
| NeverRetryAfterSpend | With 3.003 left, the prior 36.797 withdrawal is recognized before any funds check. |
| NeverBothRolledBack | A fill trap leaves both holds and the two placement records intact. |

The operation and ID fix the payload for one authenticated buyer and season.
A duplicate denotes retrieval of a committed result outside the reducer.
The model checks economic effects only. A refusal creates no committed key.
The venue supplies eligible actions in either order. Timing and guards are
covered separately by [SealedTrade](../trade/SealedTrade.tla). This model
abstracts release priority, assumes funded maker liquidity for two lots,
and refuses short funding for an indivisible lot. The reference can resize
fractional bids. See `parkDeferred` in `src/backend/main.mo` and `withdraw`
in `src/backend/mixins/UserAccount.mo`. There is no external ledger transfer,
production path, progress guarantee or implementation evidence in this model.

Run from the RSX project root with the pinned TLA+ 1.7.4 JAR.

```sh
export TLC_JAR="$PWD/target/tools/tla2tools.jar"
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$(mktemp -d)/design"
```

Check `wallet-holds` and its seven witnesses in the report. Both controls
must refute `WalletSafety` after the initial state. `withdraw-locked-funds`
spends 240 with a 101.101 hold. `clear-unrelated-hold` cancels one bid and
zeros the aggregate while the other still holds 102.102.
