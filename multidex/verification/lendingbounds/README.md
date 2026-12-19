# Cash-only LP arithmetic

This is a conditional design check for [MULTIDEX §7.3](../../MULTIDEX.md#73-value-minting-and-withdrawal-arithmetic). It assumes one fungible vault containing only free ckUSDC. There are no loans, LP locks, arrears, open AMM orders, impairments, trading profits or other assets. A funded personal [collateral pool](../poolbounds/README.md) remains a separate claim. None of these calculations authorizes lending, changes how the exchange handles public funds or proves a deployed canister.

The [reference replay](../lendingreference/README.md) exercises the original Motoko decisions. The arithmetic runner checks the source hashes and four states in its [saved observations](../lendingreference/replay.json), including both wallets, both LP balances, supply, cash, NAV, loans and locks. It does not execute the Motoko fixture itself. The [IC model](../lendingcash/README.md) explores scheduling and atomicity. This folder tests arithmetic independently at the proposed native precision. The last fee policy below is a separate alternative.

## Repeat locally

Use the original checkout at `/tmp/public-multidex` or pass `--upstream PATH`. The [runner](check.py) reads pinned Git objects without fetching. Use Python 3 and Z3 4.15.4.

```sh
python3 -B verification/lendingbounds/check.py --check
out=$(mktemp -d)
python3 -B verification/lendingbounds/check.py --check --emit "$out/queries"
z3 "$out/queries/no_incumbent_dilution.smt2"
```

All 32 programs require three answers. A violating assignment must be unsatisfiable, a boundary witness satisfiable and a deliberate rule change or adverse case satisfiable. The checks reject timeouts, unknown answers, changed input digests and changed programs. [The snapshot](summary.json) also contains five integer examples. Use `--write` only after reviewing changed rules or evidence. The checks use exact integers and positive denominators. They encode each floor q of n/d as qd ≤ n < (q + 1)d.

## Who can enter and what they receive

H is vault cash, S outstanding shares, B gross cost basis, V contributed free cash and U one whole unit. In the proposed profile one cash atom and one LP atom use six decimal places, U = 1,000,000. The original uses eight. Check the first-deposit minimum again at settlement, including after another owner exits. Sweep ownerless free cash to treasury before a new first mint. Require V ≥ 1,000 U and set H = S = B = V. Later deposits require V ≥ 10 U or all the remaining free wallet balance.

Cash is already 100% of value, so a cash-only top-up cannot worsen its weight. Despite that, its midpoint weight is twice the 50% target and incurs the original 10% maximum discount. The first mint escapes the discount through the empty-value branch. Compute against the state before adding V.

```text
E    = floor(9 V / 10)
raw  = floor(E (S + U) / (H + U))
m    = min(raw, floor(V S / H))
```

The original uses raw. **The additional cap is a proposed change.** It gives mH ≤ VS, so (H + V)/(S + m) ≥ H/S. Each existing holder keeps at least the previous gross value of their stake. For S ≥ 9 U the discounted raw issuance already satisfies the bound. Below that supply, the offset can outweigh the entry discount.

For example, one owner deposits 1,000 then burns 999 for 995.004. H is 4.996 and S is 1. A second owner contributes 10. The next values are alternative immediate redemption quotes from the same post-mint state. They are never paid together.

| Rule and precision | New LP | First owner's quote | Second owner's quote |
|---|---:|---:|---:|
| Original, 8 decimals | 3.00200133 | 3.73213669 | 11.20387930 |
| Original formula, 6 decimals | 3.002001 | 3.732136 | 11.203879 |
| Capped, 6 decimals | 2.001601 | 4.976016 | 9.959999 |

The first owner's pre-deposit quote was 4.976016. See `offset.*` in the Motoko replay for the original supply, issuance and second owner's payment. The cap constrains minting for a new owner or for a group that already owns shares. With a held before mint, (a + m)(H + V)/(S + m) ≤ aH/S + V. For a partial burn x ≤ a receiving P, P + (a − x)(H − P)/(S − x) ≤ aH/S when PS ≤ xH.

**Protect the entrant too.** Refuse zero issuance. Require at least two LP atoms per positive account after mint or burn. A holder can then fully exit for at least one cash atom as long as H ≥ S. Still require independent owner minima on shares and immediate cash value, rechecked before commitment. A first mint of 1,666.666250 followed by burning all but two LP atoms leaves H = 6.666667 and S = 0.000002. A contribution of 10 receives two LP atoms under the cap, with an immediate quote of just 8.30. A minimum of 8.300001 should refuse this mint even if the share count matches.

## Exit, conservation and capacity

For a burn x of positive owned shares, the original cash-only payout is P = floor(249 H x / (250 S)). Apply one floor. Refuse P = 0 or P below the owner's minimum. After a partial burn the reference retains H − P in the vault. On the final burn sweep the entire remaining ceil(H/250) to treasury, leaving zero supply and cash. Update B by adding gross V on mint and flooring B(S − x)/S on burn. The checks preserve S ≤ B ≤ H. Without fees, yield, losses or other inflows the par case H = S stays at par under gross issuance and gross redemption.

Wallet free, held and locked money, segregated cash, vault inventory and other customer and protocol claims count once each. Shares convey title to inventory and never add another cash claim. The arithmetic assumes [48 lifetime inbound rows](../../exchange/src/state.rs) of at most [10²⁵ atoms each](../../exchange/src/engine.rs). Their total of 4.8 × 10²⁶ is below the 10²⁸ wallet bound. Balances fit u128. Products such as 249 H x can exceed u128. Use checked wide division, cancelling H = NAV exactly first. The checked numerators up to 250 (4.8 × 10²⁶ + U)² fit 256 bits. Revisit these bounds if rows recycle or new inflows appear.

Write R for remaining journal entries, C for funded personal pools, A for positive LP accounts and D for pending deposits. Set aside C + A + 2D entries before considering other commitments. The exchange has 16 seats and up to 1,024 funded personal pools. Each new deposit stage needs at least 1,024 + 3 entries after these reservations, covering the legacy reserve, stage, decision and possible new LP exit. A result consumes one record and releases two rights, possibly adding one LP owner. A full LP exit consumes one record and removes one right. An ordinary partial exit cannot spend the full exit reservation. These calculations assume every other writer deducts the outstanding rights first. They guarantee no timer progress or external payout.

## Separate fee policy for review

Under the original fee retention rule, the same owner can receive part of an earlier exit fee on a later burn. For a single 1,000 LP holder with H = 1,000, burning 1,000 in one go pays 996. Burning 500 twice pays 498 and 499.992, or 997.992 in total.

One proposal assigns the fee immediately to a distinct reserve excluded from LP NAV. For each burn charge gross G = floor(Hx/S), pay floor(249 G/250), set aside G minus the payout, and remove G from vault cash. The same two burns then pay 498 each. This changes fee ownership and rounds the customer payment down by up to one additional atom. Use the same rounding in quotes, minima and settlement if adopting this rule. The reserve still counts toward custody liabilities. No recipient or use for it has been approved.

With no intervening activity and x + y ≤ S, Z3 checks that the two gross debits sum to at most the single gross debit. They are equal on a full exit. Flooring the two payouts separately then gives no split advantage. Two burns closing the entire supply can pay one atom less than one full burn. Keeping the original single-floor payout while debiting G can still pay one atom extra. The `roundingSplit` vector starts with 1,000, adds 10.000001, burns 251 LP atoms and then the rest. The two-floor proposal prevents the extra atom.

The result does not imply equality across different owners, timings, orderings or intervening cash flows. These claims do not cover a lent or multi-asset basket, dispute handling, code correspondence, installation, or end-to-end availability of a withdrawal.
