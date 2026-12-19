# T-09 minimum output for a two-leg swap

[NetMinimum.tla](NetMinimum.tla) checks the [whole-swap authorization rule](../../SAFETY_AND_FAIRNESS.md#2-protect-the-whole-balance-sheet) for an opt-in partial base-to-base swap. It starts with a **selected pair of executable depth plans**. Its job is to decide whether both legs may settle together in one local exchange update. It does not choose the best purchase, minimize the source sale or prove that a rejected plan has no acceptable alternative.

## What the customer approves

The receipt binds the customer, the two assets and keys, maximum source, both price limits, both destination minima, partial permission and deadline. The three amount terms must be positive. Let `Q` be the requested maximum source, `S` the proposed sale, `D` the net destination, `A` the absolute minimum and `M` the minimum for a full-size sale. All of these tests must pass.

- Sell a positive amount at most `Q`. Require `S = Q` unless partial execution was reviewed.
- Buy a positive amount. Check every source bid against the floor and every destination ask against the cap. Equality qualifies.
- The purchase gross plus its taker fees must be covered by the sale gross less its taker fees. The customer's existing free cash, order holds and withdrawal locks are unavailable for this purpose.
- Require **both** `D ≥ A` and `D × Q ≥ M × S`. Compare products directly. Dividing and flooring the right side can allow a one-atom underpayment.

The scale is 100 atoms per token in these fixtures. Prices are quote atoms per 100 base atoms. Every nonempty leg has two maker slices. Floor each slice's gross and the 5 bps maker and 10 bps taker fees independently. Allocate half the sum of those two fees, rounded down, to the vault and the rest to treasury. Fees are in quote atoms, so the net destination equals the credited destination quantity. The remaining quote proceeds stay free. A failed gate records a killed pair without any economic effect. A missing leg never authorizes a cash-only sale.

## Boundary examples

With `Q = 200`, the customer can sell at most two source tokens. All numbers below are atoms.

| Sold | Net destination | Absolute minimum | Full-size minimum | Outcome |
|---:|---:|---:|---:|---|
| 100 | 950 | 950 | 1,900 | Both equalities pass |
| 100 | 951 | 950 | 1,900 | Both pass with one extra destination atom |
| 100 | 949 | 950 | 1,800 | Absolute minimum fails alone |
| 100 | 949 | 900 | 1,900 | Proportional minimum fails alone |
| 100 | 950 | 900 | 1,901 | Reject 950 against the exact threshold of 950.5 |
| 101 | 950 | 950 | 1,900 | The extra source atom breaks the rate |
| 200 | 1,900 | 950 | 1,900 | The full sale meets both minima |
| 100 | 903 | 903 | 1,806 | Both prices and both outputs are at their limits |
| 100 | 903 | 900 | 1,900 | Both prices pass and the aggregate rate fails |

For the first row the selected sale grosses 9,989 with nine taker fee atoms. The purchase grosses 9,511 with eight taker fee atoms. The 461 residual raises free cash from 4,980 to 5,441. The two maker accounts and fee pools balance independently. The final two rows use a sale at 95 and purchase at 10.50. Per-slice floors leave 9,492 to fund a 9,490 debit. These small fixtures demonstrate how apparently acceptable per-leg slippage can miss the whole-swap minimum.

The funding boundary is checked separately. A net sale of 9,980 can fund a purchase costing exactly 9,980 including fees. Changing the selected purchase to cost 9,981 kills both legs, despite 4,980 free cash. One-tick bid and ask violations each fail independently with sufficient funding.

## What the IC model checks

- **Review and depth.** Editing a reviewed minimum in the modeled client prevents submission until review. The live plan can improve or deteriorate before the exchange receives the request. Rechain records changes to the eligible depth so replay evaluates the same history.
- **Commit.** A single Rechain dispatch checks the venue, reserve and maker control owners. The latter two remain unchanged. ICRules applies the host commit boundary after dispatch. A trap cannot publish a ticket, fill, balance, fee or journal suffix. An independent table checks complete owner images and journal contents. Conservation is checked separately in each of the three assets.
- **Retry.** ICIngress can forget a committed reply. A new envelope can recover the same receipt without a second trade. The original killed outcome survives restoration of missing depth. Changing either minimum or partial permission under the same keys conflicts. ICClock distinguishes an expired new command from replay of a committed decision at the deadline. After a trap, a retry succeeds only while the terms remain live.

## Reproduce locally

From the repository root with the pinned CDK RSX 0.1.5 CLI, Java and TLA+ tools 1.7.4, use a fresh output directory. Set `TLC_JAR` if the jar is outside `multidex/target/tools/tla2tools.jar`.

```sh
out=$(mktemp -d)
python3 -B verification/netminimum/check.py "$out/netminimum" --check
```

[The summary](summary.json) records 118 distinct states across 26 scenarios, 35 reachable witnesses and 30 refuted fault variants. The [runner](check.py) verifies the IC target and module digests, the complete search queue, the expected action path for each witness and each fault, and the invariant that fails. Faults include replacing either minimum, rounding down a fractional threshold, spending existing cash, paying a source-only result, retaining a journal entry after a trap and replaying a changed request.

This bounded design assumes funded and eligible maker slices, disjoint ownership, a disarmed maker timer, one customer, one pair of keys, and at most one retry. A book name represents a selected plan. Maker funds and fills are aggregated by leg. Outstanding depth, matching priority, candidate generation, full-width arithmetic, handoff from the review UI, message authentication and history rollover require separate checks. No external ledger calls or public transactions are made. The model supplies no proof of implementation correspondence or production readiness.
