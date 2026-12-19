# D-06 · Replace an order and wait for a price round

**Local PocketIC only.** Root v13 uses test principals and five valueless [ICRC ledgers](../../exchange/test/ledgers.mjs). This guide covers the staged replacement choice in [C4](../../MULTIDEX.md#c4-trade-and-cancel). The separate [immediate replacement](../replacements/API.md) can match a resting order's successor on submission.

## What the customer approves

1. Select the market. For a waiting limit or fill-or-kill order, use **Check staged order** with its original request key. For a resting order, select it under **Replace a resting order**. This includes a released limit with an open remainder.
2. Choose **Replace with a staged limit**. Enter a **full new quantity**, limit price and deadline. Check the original hold, estimated available funds, fees, price epoch and both request keys in [the review](../../exchange/client/stage-replace-form.mjs).
3. Confirm once. **Cancellation can be final even if the new limit fails.** A fill before acceptance stands and can reduce the hold available for reuse. If a waiting order has become a public order, refresh and review that remainder separately. A fully filled or expired order cannot be replaced.
4. Check both outcomes. A successful successor joins the back of the queue on the same market and side. It starts its own cancellation clock. It can later fill partially and rest until its new deadline. The old priority, expiry, post-only and fill-or-kill instructions all end with the parent.

The [reserve calculation](../../exchange/src/spot/units.rs) requires the full base amount for a sale. For a buy it rounds the gross cost up to a ckUSDC atom, then adds a 0.10% fee allowance rounded up. Parking charges no fee. The exchange never silently reduces the authorized size.

For example, suppose a bid holds 10.01 ckUSDC and the wallet has 4.99 free. With no intervening fill, cancelling makes 15 available. Buying one unit at 11 reserves 11.011 and leaves 3.989 free. Requesting one at 22 instead needs 22.022. The desk blocks a known shortfall at review. If the exchange finds a shortfall after cancellation, it records refusal 6 and leaves 15 free. The [trade scenario](../stage-replace-trade.mjs) also tracks 0.501 locked for a payout and 15 in a pool. Both remain separate.

## Request and timing

The [Wire methods](../../exchange/src/venue/stage_replace_api.rs) share one receipt type.

```text
update replace_with_stage(old_key: u64, parent_id: u64, waiting: bool,
                          key: u64, asset: u8, side: u8, amount: u128,
                          price: u128, epoch: u64, deadline_ns: u64, extended: bool)
query  stage_replacement(key: u64)
```

| Input | Meaning |
|---|---|
| `old_key`, `key` | Original owner request key and fresh successor request key. Both must be positive and distinct. |
| `waiting`, `parent_id` | For `true`, use the private stage sequence from `stage_detail(old_key)`. For `false`, use the public ticket ID from `order_status([old_key])`. The phase matters even when both numbers coincide. |
| `asset`, `side` | The parent's base asset, 1 ckBTC, 2 ckETH, 3 ICP or 4 ckSOL. Buy is 0 and sell is 1. All books quote in test ckUSDC. |
| `amount`, `price` | Integer base ledger atoms and units of 10⁻⁸ ckUSDC per whole base token. |
| `epoch`, `deadline_ns`, `extended` | Current positive pricing epoch, absolute IC deadline in nanoseconds and explicit consent to the stall policy. |

**Parent eligibility.** A waiting parent is committed for three seconds. From age 3 to just before 15 seconds, an active round dispatched strictly after the parent's acceptance still blocks cancellation. Equal dispatch time does not block it. [Ready work on the same market](../../exchange/src/venue/release.rs) takes precedence over replacement, including a timeout due at 15 seconds. A late timer can delay a refund. Check the wallet before spending.

**Successor eligibility.** The desk offers 5, 10 or 15 seconds from review, or 30 seconds with explicit stall consent. The exchange checks the remaining time at acceptance. A short deadline must be positive and at most 15 seconds away. An extended deadline must be more than 15 and at most 60 seconds away. Delivery delay can invalidate either choice. If the parent remains eligible, the exchange can cancel it and refuse the successor with code 12.

An eligible price round must start strictly after successor acceptance in the same epoch. A ready later publication wins even at age 15 seconds. Only the [extended policy](../stall/API.md) permits a fallback then. With no later publication, a valid prior test reference up to 180 seconds old caps bids at 102% of the mark or floors asks at 98%. The tighter customer limit wins. An unusable reference returns the reserve. Hard expiry prevents trading at equality.

## Read both flags

| `cancelled` | `parked` | Meaning |
|---|---|---|
| false | false | The returned update made no replacement. An independent expiry, disconnect or epoch sweep may have run. Refresh before reviewing again. |
| true | false | Cancellation committed. Placement failed with 3 paused, 5 invalid terms, 6 insufficient funds, 7 capacity or 12 invalid deadline. The successor key is spent and `sequence=0`. |
| true | true | Code 0. Cancellation and parking committed. The positive `sequence` identifies the new stage. Public priority and a public ID are assigned only on release. |

Common refusals before cancellation include 1 forbidden, 4 no customer seat, 5 malformed request, 7 ready work or protected journal space, 8 missing or foreign parent, 10 conflicting key, ID, terms or epoch, 13 changed phase or closed parent, and 14 commitment. **Codes 5 and 7 alone cannot tell you whether the parent was cancelled.**

If you only want to exit, use ordinary cancellation. It has a separate admission path during ready work and the protected journal period. A waiting order's commitment still applies.

## Recover a missing reply

Keep the original browser storage, origin, exchange and customer. Choose **Check status**. The [gateway](../../exchange/test/stage-replace-gateway.mjs) reads evidence without sending another trade.

* Query `stage_replacement(key)` as the original owner using the **successor key**. A recorded decision echoes all eleven inputs and adds `code: u8`, `cancelled: bool`, `parked: bool`, `rule: u8`, `sequence: u64`, `revision: u64` and `when_ns: u64`. Rule 1 records the v13 decision. The revision and IC acceptance time stay fixed.
* [Check the original terms and parent](../../exchange/client/stage-replace.mjs). A cancelled waiting parent has stage status 4 for fill-or-kill or 20 for limit, plus 32 if extended. A cancelled public ticket has order status 3 and zero hold. Earlier fills remain final.
* For a parked successor, check `stage_detail(key)` against the stored sequence and terms. Short and extended limits wait with statuses 17 and 49 respectively. Status 18 or 50 means a ticket was created. Read the linked ticket for current fills and remaining hold. The original decision survives release, cancellation, refund and expiry.
* An empty authorized lookup returns code 0, the supplied key, both flags false and all other fields zero or false. Forbidden callers receive 1 and an authorized lookup of key zero receives 5. **An empty read cannot establish rejection.** Without a matching returned rejection or consistent decision, leave the request unresolved. Avoid a new key or a second trade.
* An exact retry of a committed decision returns its original outcome before any sweep, renewal or new funding check. Changed valid terms conflict with code 10. A standalone stage cannot claim the successor key. The owner can still cancel a live successor or select it as a new parent.

## Withdrawing while the trade is unresolved

An owner whose replacement never arrived can see the same empty query as an owner whose replacement is delayed. Keep the trade pending. The [withdrawal path](../../exchange/client/README.md#withdraw-while-a-staged-replacement-is-unanswered) allows a separate review against currently free funds. It requires a different key, the same owner and exchange, an explicit amount, the pinned ledger and the quoted fee. Never assume that the parent will release its hold in time to fund a payout. The canister checks spendable funds again.

If the withdrawal prepares first, the replacement can still cancel the parent and fail for lack of funds. If the replacement parks first, the withdrawal might fail. A lost withdrawal reply gets a separate status check. A mismatched or empty read alone cannot clear the request. Checking a paid withdrawal leaves a pending trade visible. The [ICP exit model](exit/README.md) checks both orders of admission. The [installed browser exercise](../stage-replace-exit.mjs) also loses the payout reply and checks the ledger debit.

## Reading a released sell order

The desk joins the released ticket to its stage before showing a sale review. The exchange checks the join again at replacement. Use the effective minimum after any tightening and the earlier release receipt to separate taker and maker fees. The [rounding bound](../sellbounds/README.md) accounts for per-fill rounding across compaction. With zero initial taker proceeds, a later 2,000-atom fill can have at most one atom of maker fees. A reported fee of two fails the check. The desk also checks the cancelled ticket against its original stage when recovering the decision.

## Persistence and limits

[Rechain actions 42–45](../../exchange/src/venue/stage_replace.rs) cover waiting short, waiting extended, resting short and resting extended. [The projection](../../exchange/src/venue/staging/replace.rs) releases only the current hold, removes any waiting parent before append and commits one revision including the outcome. An armed maker lease renews once. No ledger call or Takt payment is needed. A failed atomic commit publishes neither change. [Root v13](../../exchange/src/root/memory/v13.rs) retains earlier immediate receipts. [Venue v11](../../exchange/src/venue/memory/v11.rs) starts the staged decision index empty on conversion.

The shared capacity is 128 working and waiting orders. Decisions consume space in a [65,536-record journal](../../exchange/src/history.rs) with protected recovery capacity. Rebinding a nonempty index requires a journal scan. The [original exchange](REFERENCE.md) has different queue, fee and priority rules. Pool-owned trading, automatic recovery after loss of local request evidence and continued admission after permanent capacity exhaustion remain outside this flow.

The [waiting](model/README.md) and [phase](phase/README.md) models check bounded ICP schedules. [Native tests](../../exchange/src/venue/tests/stage_replace.rs), [capacity checks](../stage-replace-capacity.mjs), [browser recovery](../stage-replace-browser.mjs), [KEEP upgrades](../keep-stage-replace.mjs) and [rollback controls](../restage-trap.mjs) exercise separate implementation paths. These checks do not establish production readiness.


## Differences from the reference

This local build requires an explicit deadline. The upstream successor can remain open until cancelled or cleaned up. The desk warns about a possible self-cross and a limit at least 5% through the best opposing quote. The reference also applies a separate **hard price band against a positive mark**. The local staged flow does not enforce that mark-based admission test. The 2% stall rule governs an already parked order. Immediate orders can trade ahead of waiting orders until a release is ready. An ordinary bulk cancellation through a public ID leaves private pending entries in place. Use the individual stage controls for those entries.
