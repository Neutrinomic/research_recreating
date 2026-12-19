# Per-ledger spot reserve arithmetic

These [integer equations](Reserves.smt2) check a proposed fully reserved spot exchange. Trading is internal. Two authenticated ICRC deposits fund the two sides. After a match the withdrawing account pays the external transfer fee in the withdrawn asset. The checks use mathematical integers with no finite amount bound or conversion to a common dollar valuation. They have no connection to live ledgers.

## Reproduce the results

Run from the RSX project root with Python 3.11+ and Z3 4.15.4. Use a fresh output directory.

```sh
python3 proof/reserves/check.py target/reserves
cmp target/reserves/summary.json proof/reserves/summary.json
z3 target/reserves/funded_trade_then_withdraw.smt2
z3 target/reserves/refund_after_lost_success.smt2
```

[check.py](check.py) uses the [shared solver runner](../solver.py) to write all standalone SMT-LIB queries, replies and a JSON report. Compare with the [recorded run](summary.json). The first replay above must yield `unsat` for the counterexample search. The second must yield `sat` for the injected fault. A timeout, error or unexpected result fails the run. The report lists 13 successful counterexample searches, 8 reachable arithmetic fixtures and 9 detected faults.

## What backs each claim

For **each ledger independently**, let C be physical custody, W the sum of open withdrawals including fees and M the amount the ledger has already deducted for those still-unresolved requests. M is a proof variable. It cannot authorize spending.

```text
covered = unposted receipts + available + order holds + counterparty balance
        + vault fees + treasury fees + other obligations and segregated surplus
0 ≤ M ≤ W
C + M = covered + W
C ≥ covered
```

All components are nonnegative. Available excludes order holds and withdrawals. The active account is the buyer on the quote ledger and the seller on the base ledger. Each has a separate recipient balance for the counterparty. Other participants can have prior claims and open operations. The two books use distinct ledgers. A surplus in one asset provides zero cover for a shortfall in another.

| Step | Reserve change on the affected ledger |
|---|---|
| Deposit observed | Add the amount actually received to C and unposted receipts. A payer fee outside custody creates no exchange liability. |
| Credit | Move a matching unused receipt from unposted to available. A replay, mismatched ledger or failed evidence check leaves the receipt unavailable. |
| Stage | Move required atoms from available to held. Both orders are fully backed. Cancellation reverses only this order’s hold. |
| Match | Transfer base, quote and both fee shares in one commit. Keep a fresh hold for the remaining size. Release price improvement and excess fee reserve once. A trapped or rejected turn leaves both staged images unchanged. |
| Request withdrawal | Move principal plus the exact ledger fee from available to W. An unavailable amount produces no change. |
| Outcome unknown | Keep W locked whether the payment happened or not. If it happened, C decreases and M increases by the same amount. The local account cannot distinguish those histories. |
| Definitive nonpayment | Return the whole pending amount, including the fee. The ledger must no longer be able to commit this request. A rejection of a retry alone cannot establish that fact. |
| Definitive payment | Remove the same amount from M and W. The physical debit occurred once. Free cash, unrelated order holds and other obligations stay unchanged. |

## Rounding and the matched order

B and Q are positive atoms per whole base and quote token. They can differ. The price p is in units of 10⁻⁸ whole quote per whole base. For q base atoms at buy limit L and a positive fill f ≤ q at p ≤ L, use

```text
cost(q) = ceil(q × L × Q / (B × 10⁸))
hold(q) = cost(q) + ceil(cost(q) / 1,000)
gross   = floor(f × p × Q / (B × 10⁸))
fee     = floor(gross × rate / 100,000)     for each party
```

The rate is an integer in tenths of a basis point from 0 to 100. Reject zero gross. Gross plus the remaining ceiling fits in the initial cost ceiling. Independently, the gross plus the buyer fee and remaining hold fit in the initial hold. The seller receives gross less the seller fee. The vault receives half the total fee rounded down and the treasury receives the rest. The two-ledger check also compares both recipients, retained holds and protocol shares. One-sided settlement or an odd atom assigned to the wrong fee account can preserve per-ledger totals and still fail that check.

The combined query starts at zero, accepts two deposits, reserves both orders, executes one slice and withdraws from remaining free quote with the remainder still held. It uses actual integer prices and atom conversions. Separate checks permit arbitrary solvent starting books. The first fixture uses 8 base decimals and 6 quote decimals. A 250.000000 deposit and a bid for 2 at 101 lock 202.202000. One fills at 100. Remaining buyer cash is 48.799000 free plus 101.101000 held. A 48.798000 withdrawal and 0.001000 ledger fee consume exactly the free cash. Physical custody is either 250.000000 or 201.201000 during uncertainty. In both cases the hold remains intact. A reverse 6-to-8 fixture splits 1,500,015 fee atoms into 750,007 and 750,008.

## Limits

These proofs assume authenticated ledger configuration, stable decimals, trusted exact deposit and withdrawal evidence, correct beneficiary and block identity, durable deduplication, separate hold ownership and atomic application of each selected transition. The query checks supplied evidence flags and the arithmetic effect of a repeated credit. The storage and delivery protocols require independent checks. The combined path assumes two equally sized funded orders, no borrowing, one asset pair, one execution price, one slice and one independent withdrawal decision. It does not derive general order matching, guarantee progress, establish solvency of an operating exchange or test a canister. A fee change requires a new exact authorization after definitive resolution of the original request.
