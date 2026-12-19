# Equal claims on a simulated insurance fund

The [reference quote](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L16782-L16805) uses one whole unit of virtual cash and virtual shares. With 20 ICPUSD left, 200 shares and requests for 100 each, the first redemption pays 10.44776119 and the second 9.55223881. This is a counterexample to equal realized payouts even though neither payment individually exceeds cash.

[Insurance.smt2](Insurance.smt2) considers a **new, separate tranche**. Use one immutable settlement snapshot, burn at most the unlocked shares owned by each requester, and reserve the total accepted payout before posting individual credits. With cash B, uncollected arrears A and supply I, each accepted withdrawal of x pays floor(xB/I). A positive minimum is mandatory. The same-round equal claims each receive 10. Uncollected arrears have no immediate spending value. Every holder must understand the claim on future arrears they would relinquish.

Subsequent mints use floor(deposit × I / (B + A)) when the denominator is positive. Reject a zero mint. No virtual offset is used on either side. The proof assumes a controlled ledger with no arbitrary transfers to the fund, a valid opening supply, no simultaneous round mutation and no intervening yield or losses for the immediate round trip. It assumes a correct record of outstanding claims. It does not prove donation resistance, first issuance, epoch handling, fairness between rounds, solvency after new losses, or the actor protocol.

Run from the [app directory](../../README.md) with a fresh output directory.

~~~sh
python3 proof/insurance/check.py target/insurance
~~~

Eight integer counterexample searches check individual entitlement, the minimum, combined affordability for two burns, splitting, the one-atom rounding bound, protection of remaining shares, non-dilution of booked NAV and no immediate cash gain from mint then redeem. Five numerical witnesses cover normal and refused operations. Four controls test the original sequential offset, paying uncollected yield, rounding up and changing only one side of the virtual-offset formula. Each control needs a concrete counterexample. Full bids, exit ordering, and accounting of rounding residues in a live actor still need tests.
