# Protecting a cross-swap

[CrossSwap.tla](CrossSwap.tla) checks proposed RSX rules for [T-04 and T-05](../../../MULTIDEX.md#46-rsx-acceptance-checks-and-proposed-refinements). The reference [sizes the sale against destination depth](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L4688-L4718) and [caps the buy by reconstructed gross sale value and available cash](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L4743-L4787). This design caps the buy, including its fee, at **actual sale proceeds after the sale fee**. It also asks the player what outcomes they accept before the book changes.

## What the player authorizes

A player holds 2 SOL for a swap into ICP. They already own 25 ICPUSD, of which 20 backs a separate order. Both the free 5 and the held 20 must survive. The preview shows two destination lots. Recheck both sides at release. Choose the most destination lots the net proceeds can fund, then the least source needed for those lots.

- **Fill-or-kill** requires selling both SOL for both ICP in this fixture. A shortfall releases the SOL hold with no trade or fee.
- **Partial** has a confirmed minimum of 1 or 2 ICP. A result below that floor leaves the original assets intact.
- **Explicit cash fallback** is a separate choice. Only when raw ask depth remains positive but zero destination lots are executable may the player receive just ICPUSD for the executable source quantity. If one destination lot is possible and the minimum is two, refuse. If the ask disappears entirely, refuse. The receipt must distinguish a quote-only sale from a completed swap.

## Amounts and witnesses

Both makers and the trader are L0. The bid pays 100.10 per SOL, yielding 99.9999 after taker fees. The first ICP price is 99.90, costing exactly 99.9999 with fees. At 100 the ICP costs 100.10 with fees. Two SOL then yield 199.9998 while two ICP cost 200.20. The gross-budget control improperly takes 0.2002 from existing cash and still preserves the unrelated 20 hold. Checking only the hold would miss that loss.

| Witness | Outcome |
|---|---|
| NeverFull | Full fill at 99.90 leaves 25 ICPUSD and 2 ICP. |
| NeverTooThin | One cheap ask cannot satisfy fill-or-kill. No assets move. |
| NeverPartial | One cheap ask and a floor of one leave 1 SOL, 1 ICP and 25 ICPUSD. |
| NeverNetLimit | Two asks at 100 and a floor of one allow just 1 ICP. The remaining 99.8998 ICPUSD brings cash to 124.8998. |
| NeverFloor | One executable cheap ask misses the confirmed minimum of two, even with cash fallback enabled. |
| NeverStale | Expired asks without cash consent leave 2 SOL and 25 ICPUSD, including after retry. |
| NeverCashOnly | With explicit permission, expired offers can result in zero ICP, 224.9998 ICPUSD and no SOL. A retry preserves the outcome. |
| NeverEmpty | Zero displayed depth prevents even an opted-in quote-only sale. |
| NeverRolledBack | A trap with sufficient depth preserves the 2 SOL hold, balances and empty history. |

## Scope of the check

One Rechain dispatch records the ticket and balances, and ICRules models the atomic turn. A terminal refusal releases only the source hold. An independent outcome table checks the chosen lots, individual fees, both external counterparties, protocol shares, conservation and replay. Five controls substitute gross proceeds, lower the output minimum, omit cash consent, allow a partial fill-or-kill or keep writes after a trap.

The model uses whole lots and exact millionths of ICPUSD for these prices. Each leg has one funded maker and one price inside the accepted band. A trapped turn may retry on the same book. A duplicate after a decision sees restored preview liquidity. External authentication, UI rendering, multiple makers, fractional rounding, route selection, price eligibility, delivery timing and eventual completion need separate evidence.
