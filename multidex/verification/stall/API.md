# A customer's instructions when prices stall

This extension applies to the four fully funded books on [the local exchange](../../exchange/README.md). Customers pay in test ckUSDC. The local USD reference assumes a one-to-one peg. That assumption and the local publisher set require a separate decision before real funds can be considered.

## Choosing an order

Both new [updates](../../exchange/src/venue/stage_api.rs) take the same arguments in the same order as their short counterparts and return a u8 result. Wire types are `asset: u8, key: u64, side: u8, amount: u128, price: u128, epoch: u64, deadline_ns: u64`. The amount is in base atoms. The price is in E8 ckUSDC per whole base token. A bid uses side 0 and an ask uses side 1.

| Method | Time remaining at acceptance | If a later price round is ready | If still waiting when service runs at age 15 seconds or later |
|---|---|---|---|
| `stage_fok` | Positive, at most 15 s | Fill the entire amount or kill | Expire |
| `stage_limit` | Positive, at most 15 s | Allow a partial fill and book the balance | Expire |
| `stage_stall_fok` | More than 15 s, at most 60 s | Fill the entire amount or kill | Refund without touching the book if no later round is ready |
| `stage_stall_limit` | More than 15 s, at most 60 s | Allow a partial fill and book the balance | Use the tighter limit described below if no later round is ready |

The [desk](../../exchange/client/README.md) offers the extended choice with an absolute deadline 30 seconds from review. Waiting too long to confirm requires a new review. An invalid remaining window returns 12. Neither delivery of an earlier request nor an upgrade grants the new permission. A customer key binds the whole authorization including policy and deadline. Exact replay returns 0 even after expiry. Changing policy or terms under that key returns 10. Normal [market and admission refusals](../staging/API.md) apply.

## Which event wins

The [worker](../../exchange/src/venue/release.rs) reads the current IC time, pricing epoch, customer cutoffs and accepted publications at service. At equality the hard order deadline or disconnect cutoff precludes a trade. A pause or new pricing epoch invalidates waiting instructions. Commitment cannot defer safety refunds. After three seconds the owner can cancel unless a collection dispatched strictly after acceptance is active. At 15 seconds this collection can no longer prevent cancellation. A timer may be delivered late. Check for the committed disposition before spending.

If an applied, valid publication exists from a dispatch strictly after acceptance, service uses the original price even at or after 15 seconds. An in-flight request alone cannot release an order. With no qualifying publication at service, the first extended limit in that market can use a prior accepted primary or anchor reference from its epoch. Require a positive value, dispatch at or before acceptance, and an observation no older than 180 seconds at execution. The age limit includes equality. The source must have been accepted by the price reducer. A caller cannot pass in a price, choose a winner or pick a processing branch.

The [tightening rule](../../exchange/src/venue/stall.rs) is expressed in E8 ticks.

- For a bid use the smaller of the submitted bid and `floor(102 × mark / 100)`.
- For an ask use the larger of the submitted ask and `ceil(98 × mark / 100)`.
- Validate the new notional in native ledger units. If it is unrepresentable or rounds below one quote atom, release the full reservation. A missing, stale or unusable reference also causes a full refund.
- Match at actual maker prices in price-time order, applying the existing self-trade rule. A limit can rest at the effective price until the original cutoff. An eligible instruction waiting for service blocks new takers on that market. It cannot block cancellation or exits.
- No local pool, AMM, margin or privileged maker role is provisioned. The decision uses funded customer orders. The [source matrix](../orderhandles/TIMEOUT.md) lists additional protection and ownership rules needed before other maker types can participate.

A later receipt or retry cannot reopen a closed decision. A fresh publication can affect another waiting order. The [ICP race model](../stallpolicy/README.md) compares publication, service and cancellation in all six orders starting one nanosecond before the stall, at equality and one nanosecond after.

## Receipt and recovery

Use `stage_status` or `stage_page` for the immutable decision. Use `stage_detail` or `stage_list` to include the linked limit ticket. In an extended instruction add 32 to the [original FOK](../staging/API.md) or [limit](../stagerest/API.md) status. Earlier clients may reject unfamiliar statuses. Use a current desk before opting in.

| Outcome | Extended FOK | Extended limit |
|---|---|---|
| Waiting, entire original reserve held | 33 | 49 |
| Book ticket created | 34 filled, 35 killed against depth | 50 released |
| Cancelled, expired, disconnected, paused, epoch reset | 36–40 | 52–56 |
| Unable to settle safely | 41 | 57 |
| No valid prior mark at a stall | 35 killed, no ticket | 57 refunded, no ticket |

Source 0 carries no price decision. Sources 1 and 2 mean a qualifying later primary or anchor. Sources 3 and 4 mean a prior primary or anchor used to tighten a limit. Source 5 means no executable stall attempt. It has zero mark, round, evidence clocks and public ID. A timeout FOK always uses 35 with source 5, even if a prior mark and enough depth exist. A fresh FOK killed for lack of depth uses 35 with source 1 or 2 and a permanent order ID. An unrepresentable limit keeps the evidence for its attempted price calculation. All terminal receipts record the IC decision time.

The receipt keeps the submitted limit and initial reserve. A released limit's ticket shows the effective limit and current hold. Verify the ticket's key, ID, customer, market, direction, size, deadline, release instant, price, spend and remaining hold before enabling cancellation. After a lost reply check the same installation, caller and key. Never send another order to resolve an uncertain reply.

For a sell, check [gross proceeds against the effective minimum](../sellbounds/README.md) before accepting the linked ticket. Each fill can lose less than one quote atom to rounding. The first pass has at most 127 counterparties. Later maker fills can span multiple books after compaction. Bound rounding separately for the two fee rates. A contradiction blocks cancellation through this receipt. Recheck the order and its fills under the same identity.

A customer buys two ckBTC with a limit of 12. The initial reserve is 24.024 ckUSDC. A prior reference of 10 caps the order at 10.20.

| Event | Spent including fees | Remaining hold | Cumulative returned |
|---|---:|---:|---:|
| Accepted | 0 | 24.024 | 0 |
| One ckBTC bought at 10.15 | 10.16015 | 10.2102 | 3.65365 |
| Remaining order cancelled by permanent ID | 10.16015 | 0 | 13.86385 |

Each row totals 24.024. The first fill's 0.01015 taker fee is already included. A later maker fill changes the ticket, without rewriting the release receipt. Only the current hold can be cancelled. The [browser case](../stall-browser.mjs) exercises lost replies after admission and cancellation and rejects a substituted price.

## Operating limits

The [Rechain reducer](../../exchange/src/venue/staging.rs) projects the whole disposition before committing. The [Reactor driver](../../exchange/src/venue/timer.rs) schedules a soft wake independently of the hard deadline. An otherwise idle sweep cannot take a journal record merely because a price stalled. The [capacity case](../stall-capacity.mjs) checks 128 held orders, release, compaction, cancellation and hard expiry. The [two full books](../stall-sweep.mjs) exercise 127 maker fills in one turn, then 124 fills after compaction with an expired quote, a self-cross and an ask one tick above the cap. Takt still posts ledger evidence separately. No ledger calls are needed for local staging or matching.

The original Motoko code uses binary64 arithmetic. The [offline replay](../timeoutpolicy/motoko.json) found single-tick differences on the sampled values. The test peg, positive reference requirement and integer rounding are deliberate custody policies. A publisher can delay or withhold a round. A successful local test supplies no guarantee of price integrity, public throughput or timer delivery.
