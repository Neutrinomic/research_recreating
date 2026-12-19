# Resting orders through a registered upgrade

**A resting order can stay open through local maintenance.** The [registered coordinator](../README.md) previously required every order list to be empty. It now checks the owner's placement, the live position, the public book and the worker queue. It rejects a selected or executing order before fencing. Its owner can wait for execution or a price reversal, then check the position again.

These are installed local PocketIC exercises of [J13 and J14](../../../../SPEC.md#6-attach-an-order-to-a-position) and [J21](../../../../SPEC.md#9-operate-the-service) using registry V5. Each order scenario used the [direct C13 to C14 KEEP pair](../../../REGISTRY14.md) with the same pool, governance and two ICRC ledger IDs before and after maintenance. The custody code, order rules and public canister interface are unchanged.

## What an owner sees

Two upper orders start with 2,999 atoms each of token 0 at the edge of [60,180). Both have limit 120. At 120, both positions still hold a mix of the tokens. Owner request 9 cancels order 1, removing its entire position. The next trade reaches 180 and selects order 2. The worker's full close uses request 10. The owner should refresh the next request number before signing again.

| [Run](../order-exit.mjs) | Upgrade tick | Cancel tick | Owner's cancel proceeds | Automatic close |
| --- | ---: | ---: | --- | --- |
| [Before a trade](../target/batch-9iyupidq/checks/orders-before.log) | 0 | 120 | 1,494 token 0 and 1,517 token 1 net | 3,042 token 1 net |
| [Partway through the range](../target/batch-9iyupidq/checks/orders-interior.log) | 120 | 179 | One token 0 atom available in the pool and 3,040 token 1 net | 3,042 token 1 net |

Both runs also preserved another owner's withdrawal of 100. Their old client resumed it after maintenance for 98 net. The original and current clients agreed on the results and the final inventory. Replaying a cancellation or a paid withdrawal created no additional transfer.

**Why an apparently filled position can come back.** In the [lower-order test](../order-bounce.mjs), a trade reached −181. Review stopped once while the position was selected and once during execution. Neither check stopped the pool or created a backup. A reverse trade moved the tick to −180, exactly the lower edge. The worker restored the full position without any debit or new owner request. That order then crossed KEEP. Another trade reached −181, and the second worker generation closed the position once. [One new block](../target/batch-9iyupidq/checks/orders-bounce.log) paid 3,041 net after a fee of 3.

**Small payouts.** The [three cancellation receipts](../target/batch-9iyupidq/checks/orders-dust.log) cover a ledger fee of 2. Gross amounts of 1 and 2 returned a total of 3 to spendable credit. A gross amount of 3 was reserved as soon as the position closed. Its one confirmed transfer delivered 1 net. Both versions agreed with the independent ledger.

## Full book and observed cost

The [capacity scenario](../order-capacity.mjs) created two new makers on an existing registered market. Each made 32 placements. The upper and lower lists had 16 same-time pairs each. The order ID distinguishes tied entries. The first history page contained no placements and still had a continuation. Both clients followed it. A 65th placement was refused before and after KEEP with no change to the spare position or owner balance.

The market retained 66 positions through the upgrade. The makers canceled every order and closed the spare position. The original LP position remained. Each ledger recorded exactly 32 different payout blocks. The remaining two atoms from the spare position were available in the pool.

| [Confirmed payouts](../target/batch-9iyupidq/checks/orders-capacity.log) | Gross | Fees | Combined wallet receipts |
| --- | ---: | ---: | ---: |
| Token 0 | 95,968 | 96 | 95,872 |
| Token 1 | 95,968 | 64 | 95,904 |

The [separate measurement](target/standalone.XxPMoR/orders-capacity.log) summed the cycle balance decreases for the pool, registry and both local ledgers. Initial fixture creation was excluded. Setup includes the additional funding, mints, placements and first capacity refusal. The upgrade phase covers the registered procedure. The cancellation phase includes the second capacity refusal, three invalid cancellations, and 64 accepted cancellations. The final phase includes replays, receipt verification, the spare close and the inventory check.

| Phase | Local cycles |
| --- | ---: |
| Setup | 3,147,048,049 |
| Upgrade | 22,336,153,324 |
| Cancellations | 4,939,130,044 |
| Replay and audit | 2,684,472,820 |

The cancellation phase averaged about 77.2 million local cycles per order. The three other phases are excluded from that average. This exercise used local fixture ledgers and no unrelated traffic. It does not measure live IC prices or sustainable throughput.

## What the checks establish

[The inventory reader](../order-inventory.mjs) reconstructs the original single-sided input from the full liquidity and tick endpoints using Q96 integer arithmetic. It separately calculates current principal using the clamped market price. A changed input is rejected even if the public row and its archive were changed together. The public and owner views, newest-first order list, placement and terminal events, full position history and recipient ledger evidence must agree. Worker work, disabled policy and empty queues are distinct observations.

The [independent receipt calculation](results.py) uses integer square roots of the rational tick prices for these small ticks. It computes token changes at each initialized range, adds the 3,000 ppm swap fee with rounding, accumulates Q128 growth and deducts the protocol share. It checks settlement amounts against the installed logs. Ledger block uniqueness in the capacity result comes from the checks against each ledger during the installed run. The summary retains the block counts.

The [26 installed controls](../order-controls.mjs) changed local decoded responses one case at a time and required the expected refusal. They cover missing, duplicate and reordered rows, sibling substitution, owner changes, worker markers, inconsistent history and cursors, and amount changes. An untouched observation agreed with the initial inventory afterward. The [native tests](../order-inventory.test.mjs) check both floor inequalities for edge prices and liquidity through the 128-bit limit. The [bounded models](proof/README.md) cover the exit and inventory decisions separately. See the [combined plan and instructions](../README.md#recheck-locally).

**Scope.** Maintenance still requires a quiet market, exclusive local control, an empty worker queue, observable placement commitments and the supported custody inventory. An order that is already converted at review cannot be taken through this maintenance path. Worker recovery during an upgrade is a separate [pool-level rehearsal](../../registry14/pool/rehearsal/README.md). The installed order cases do not establish the result for every possible price, legacy history or mixed ledger combination. Production readiness remains unverified.
