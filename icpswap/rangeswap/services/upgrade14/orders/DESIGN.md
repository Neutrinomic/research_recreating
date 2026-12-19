# Preserve resting positions through registered maintenance

The [agreed order lifecycle](../../../../SPEC.md#6-attach-an-order-to-a-position) distinguishes the limit from the far boundary. In a rising market the liquidity of an upper order over [60,180) starts converting at tick 60. At the requested limit 120 it can still contain both tokens. A swap reaching 180 can select it. A lower order over [−180,−60) stays resting at −180 and can be selected below −180. The pinned Motoko pool implements those comparisons in `SwapPool.mo` lines 235–259. Its order key compares limit and timestamp at lines 223–228. The RSX pool [also compares order ID](../../../src/book/projections.rs) so simultaneous placements can be distinguished.

## Example

An LP owns positions 2 and 3. Both rest at the same upper limit. Another owner has a reserved withdrawal. The operator proposes maintenance after the price has moved into the range. The [first local upgrade rehearsal](../target/batch-6gtdlq9u/checks/report.json) excluded every nonempty book. That would make this owner close a valid position or wait for a fill. Instead verify all observable locks, permit the upgrade while the worker is idle, preserve the current mix and the original input separately, and check the same two IDs after reopening.

The LP can cancel one sibling for the then-current mix and accrued income. That action removes all of its liquidity. A later trade can trigger the other sibling's automatic close. Owner and worker must never both close the same order. A lost reply cannot create a second payout. A margin that cannot cover a ledger fee remains available to the owner. The reserved withdrawal cannot be spent or resumed by the operator.

## Conditions to check

- A public resting entry corresponds to exactly one live locked position and the original owner's placement. Its direction, range, limit, timestamp, order ID, position ID and full original amounts agree. Each side is ordered by limit, placement time and order ID. Upper entries ascend and lower entries descend. The owner-only combined list is newest first.
- Every owner page, even a page without placements, advances by examined requests. Placement, optional exit, state and settlement agree with operation and LP receipts. Verify the current owner and order before using a position as historical evidence. Do not assign a replacement order's status to an older placement.
- A locked position's original amounts use its liquidity and the range edge from placement. Its current principal uses the current Q96 price clamped to that range. Both use integer floors. Compare the placement tick with the near edge, and the current tick with the far edge. An interior trade must not replace the original input on the order record.
- A selected, executing or already converted order is outside the idle maintenance cut. Reject missing or contradictory evidence even if the remaining views look consistent. A selected order stays the owner's claim. A rejection must not change its lock or pause trading. Existing checks for both ledgers, SDK callbacks, Takt, Reactor and Rechain apply throughout.
- An upgrade preserves the exact inventory, access and locks. Each later payout uses its own token, fee, recipient and unique ICRC-3 transfer block. Check the original and new clients against the actual ledgers.

These are checks of the [existing release pair](../../../REGISTRY14.md). No change to canister memory, activation, policy or payment routing is needed. A single operator, quiet market and observable fixture history remain required. The model covers finite states. Installed scenarios must exercise both sides and actual debit behavior.
