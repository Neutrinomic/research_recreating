# Preserving both replacement decisions

**Design for the next image.** The [installed R-10 check](README.md) characterizes the gap in the current v11 root. The [IC model](../replacementic/Replacement.tla) specifies an alternative. The [exchange contract](../../MULTIDEX.md#c4-trade-and-cancel) requires durable cancellation and placement outcomes when a replacement has an effect.

## Admission

Keep the existing `replace_order(old_key, key, amount, price, deadline_ns)` request and its three response fields. The authenticated owner scopes both keys. A replacement always takes the side and market from the live parent. A deadline of zero retains its existing meaning. Do not expose private terms through a public feed.

1. Authenticate and look for the stored result before checking the current book, funds, deadline or tick. On the same request return the original result, even if the successor has since filled or been cancelled. Different parent, amount, price or deadline under a used key returns conflict. Replaying a receipt must cause no expiry sweep or timer change.
2. On older images a successful placement already has a permanent parent link. Recover it from the live or archived order. An unlinked cancelled parent alone cannot reveal whether replacement was attempted or the terms of a lost request. Preserve the cancellation and return the closed result. Never fabricate a refusal reason, revive a closed parent or claim an unrelated successor.
3. For a fresh request exclude every key already held by a payment, retired payout, spot ticket, stage, swap leg, order closure or pool operation. Recheck in the reducer as well as at the API boundary, including payment continuations after an await. A different principal may own the same numeric key.
4. Check stage priority and journal headroom before touching the parent. Respect legacy recovery capacity and one final return for every funded pool. A busy response at admission leaves no result for the new key. Keep ordinary cancellation available independently.
5. The business decision cancels the exact remaining parent amount, releases its hold once, and attempts a fresh limit with the caller's terms and no inherited time priority. Partial fills and already collected fees on the parent remain final.

| Result | Parent | Successor | Exact retry |
|---|---|---|---|
| Busy before cancellation | Still live | No new record | May be reconsidered |
| Foreign, closed or conflicting request | Unchanged | Unchanged | Evaluate existing facts only |
| Accepted replacement | Cancelled | New ticket with parent link | Original success, irrespective of later ticket state |
| Cancellation followed by insufficient cash, pause, expired deadline or another business refusal | Cancelled | Permanent decision with no ticket | Original refusal code, cancelled true, placed false |
| Persistence failure or IC trap | No part of this replacement committed | No partial receipt | Read both keys before any fresh consent |

## Recorded transition and upgrade

Use a new action discriminator in the existing private Rechain envelope. Record the original quantity, price, deadline, key and parent, IC time and a version for the rule set. Keep the profile field's existing meaning. Never replay a past action under a current pricing or tick rule. Preserve decoders for both the legacy separate cancel and placement actions and the combined action.

Extend the next version of the venue owner with an owner-keyed receipt and assemble it through a new root version. During conversion initialize the new map empty. Keep the old fields and their migration paths unchanged. Validate each new record against its parent and check that successful placements point to the matching immutable successor. A failed placement must have no ticket, fill, ID allocation or extra charge. Validate one decision per parent for committed replacements. A direct cancellation needs no replacement record.

Prepare the cancellation and proposed successor without writing intermediate state. If placement triggers compaction, retire the **post-cancellation** parent and the original fill prefix. Preserve the original permanent IDs, parent link, hold and fee deltas. If admission of a business refusal succeeds, commit only the cancelled parent, released hold, failed result and one journal revision. If another reducer or the storage layer refuses, publish none of the replacement. Count this as one recorded dispatch regardless of whether a successor ticket exists. No ledger call, Takt operation or self-dispatch is needed for either decision.

## Verification obligations

* Play back the IC ordering witnesses against real reducer plans. At every prefix compare free, held and locked cash, pool deposits, fees, live and archived orders, permanent ID sequence, every receipt, journal length and timer work.
* Repeat the [installed fixture](keep.mjs) with the new image as the sender of the failed replacement. Exercise the original Wire client before and after KEEP. Refunding and retrying an unaffordable placement must preserve the code 6 receipt. A direct pool creation under that successor key must then conflict. Keep the earlier v11 fixture as independent migration evidence.
* Exercise successful, paused and time-expired replacements plus a full live book requiring compaction. Test both outcomes of competing replacements and both possible winners between an order and an internal cash return. Check conflicts against both swap keys and a payment already awaiting evidence.
* Interrupt after cancellation planning, projection, receipt construction, archive retirement and record publication. Verify no partial release or successor payment and replay the original after KEEP. A controlled change to a later rule must not reprice a past acknowledgement.
* Verify that the feature consumes no additional ledger calls. Measure the first and last receipts, packed-book path and KEEP reconstruction at the maximum supported load.
