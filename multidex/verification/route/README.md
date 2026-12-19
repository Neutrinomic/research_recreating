# Fill-or-kill cross-swap arithmetic

The [exchange contract](../../MULTIDEX.md#atomic-cross-swap) permits a source sale and destination purchase only when both fill exactly and the net sale proceeds cover the entire purchase. Existing quote balances cannot supplement the sale. [Route.smt2](Route.smt2) checks that rule in unbounded integer atoms, separately for source, target and quote. It extends the economic tests from [CrossSwap.tla](../../multidex/proof/swap/CrossSwap.tla) and the [reserve equations](../../multidex/proof/reserves/README.md). Only the exact fill-or-kill branch is in scope here.

## Reproduce

From the repository root with Python 3 and 64-bit Z3 4.15.4, choose a fresh directory.

```sh
python3 verification/route/check.py /tmp/route-run --check
z3 /tmp/route-run/custody_preserved.smt2
z3 /tmp/route-run/spend_gross.smt2
```

[check.py](check.py) emits one standalone query and solver response per case. The first replay should yield `unsat` for the custody counterexample search, the second `sat` for the faulty gross budget. The [reviewed report](summary.json) records the exact query digest, expected answer and observed answer for each case. The runner fails on an error, timeout, unknown or unexpected answer. With `--check` it also rejects differences from the report. Two fresh runs produced identical results.

| Kind | Result | Interpretation |
|---|---:|---|
| Integer proof obligations | 15 unsat | No assignment satisfies the counterexample under the stated assumptions. |
| Directed witnesses | 9 sat | Each specified outcome has a feasible arithmetic assignment. |
| Deliberately faulty rules | 10 sat | Each targeted counterexample is feasible, including errors that conserve the total. |

## Checks

1. **One slice.** For native amount q, price p at scale 10⁸, and B and Q atoms per whole base and quote token, gross g is the floor of q × p × Q / (B × 10⁸). The floor plus the ceiling for a resting bid’s remainder fits the original ceiling. A hold of that ceiling plus 10 bps rounded up covers the maker’s spend and remaining hold.
2. **Any finite list of slices.** Start each leg empty and append one maker slice at a time. The base case and inductive step preserve the leg totals and fee bounds. Separate checks use quotient inequalities to verify the maker fee ⌊g / 2,000⌋ and taker fee ⌊g / 1,000⌋ on every slice. Each slice gives half their sum rounded down to the protocol pool and the rest to treasury. A zero-gross or ineligible slice invalidates the plan permanently.
3. **One settlement decision.** Require the exact requested quantities, eligible funded makers, enough free source and a nonnegative remainder after both taker fees. A successful turn distributes every claim, refunds excess maker holds and credits leftover quote to the taker. Existing taker quote, holds and withdrawal locks are protected. A failed gate or trapped turn preserves all three economic books and publishes zero fills. A terminal refusal can still record two killed receipts outside these books.
4. **Each ledger independently.** Check nonnegative balances and conservation of every asset in its own units. Given initial backing, external custody plus unresolved debits already executed equals the modeled book plus the other fixed claims. Already executed debits are bounded by the unresolved lock and never enter the spending decision. Custody covers every nonpending item throughout this internal exchange. The check applies to each ledger with independently chosen external balances and prior claims.

## Directed cases

| Input | Expected result |
|---|---|
| Sell 2 at 100.10, buy 2 at 99.90 | Both legs settle. Net sale and all-in purchase are each 199.999800. The owner retains 4.980000 free quote and 20.020000 held. The two protocol accounts receive 0.300000 each. |
| Same sale, buy 2 at 100 | The purchase costs 200.200000. Reject both legs despite enough preexisting cash to cover the 0.200200 gap. |
| Sell one each at 101 and 100, buy one each at 99 | Four slices leave 2.601000 new free quote. The two protocol accounts receive 0.299250 each. |
| Only one destination unit, an ineligible maker, a zero-gross 18-decimal tail or a trapped commit | Each independent example preserves the economic state. |
| A prior withdrawal lock of 25 atoms includes 21 already paid externally | Preserve the lock and 35 held quote atoms. The owner receives only the 296-atom residual. |
| Two slices of 1,001 quote atoms each | Total maker fee zero, taker fee 2, pool zero and treasury 2. Aggregating before rounding gives a different allocation. |

The first two cases use the 9/8/6-decimal inputs of the [installed scenario](../../exchange/test/route.mjs). The four-slice example follows the [native fixture](../../exchange/src/spot/route/tests.rs). The ten controls accept gross budgeting, a partial purchase, sale alone, writes on a trap, offsetting deficits in different assets, aggregate maker fees, aggregate taker fees, a single aggregate protocol split, spending held cash or omitting a maker fee.

## Scope

The [route implementation](../../exchange/src/spot/route.rs) and [unit arithmetic](../../exchange/src/spot/units.rs) motivate the equations. This is a standalone mathematical model. It assumes disjoint ledger identities, authenticated inputs, correct price-time selection, live non-self eligibility verdicts, a consistent snapshot, properly assigned maker holds and valid refund amounts. The model aggregates makers by role. It checks group totals, not each maker’s identity. It takes the commit or trap verdict as input and does not model storage, receipt replay, network behavior, fixed-width overflow or liveness. The results are independent of the simulator’s TLA+ totals and do not establish correspondence to installed code.
