# Maker controls and custody acceptance

[Upstream API 6.0.0][pin] underlies [§4.4](../MULTIDEX.md#44-cancel-replace-and-disconnect) and [§8.2](../MULTIDEX.md#82-progression-and-maker-behavior). [C4](../MULTIDEX.md#c4-trade-and-cancel) governs custody. [J-13](../MULTIDEX.md#L406) requires an independent hard deadline.

## Verified Motoko decision order

| Action | Decisions and results |
|---|---|
| Place | Read [specs][specs] and [access policy][access]. [Limit entry][limits] authenticates, initializes, checks sealing, then refreshes the switch. Validate market, positive price and size, [price bands][collar], then [level occupancy, funding, minimum and exposure][admit]. Eviction precedes parking, so a failed park can cost a quote. Success returns a [staged ticket][stage] marked open with zero filled and the parked quantity. |
| Bulk | [Sealing][bulk] rejects every row before refresh. Otherwise refresh once, even for empty or oversized lists. Above 32 reject **all** rows. Otherwise process in input order against earlier changes. Each row has its own market, side, quantity, price, optional relative expiry, post-only flag and result. |
| Post-only | Check [absolute user expiry][expire] before [probing][post] one base atom at the original limit, up to [256 visits][iterations], without release exclusions. A funded cross kills. [Resting remainders inherit expiry][remainder]. |
| Replace | [Check sealing, refresh, then cancel][replace] a directly owned staged execution or open wallet order. Resolve placement aliases. Exclude pools and staged two-market swaps. Failed cancellation stops. Otherwise submit a plain limit on the same market and side, without post-only or user expiry. **Cancellation stands even if placement fails.** |
| Cancel | [Single cancel][cancel] authenticates and refreshes before lookup. Ownership precedes commitment. Route owned pools separately. [Cancel-all][all] refreshes after initialization, visits wallet stages, staged swaps, then resting quotes and counts successes. Match either swap leg for a market filter. Skip commitments and pools. Neither cancel checks sealing. |
| Inspect | [Owner status][status] checks staged executions, stored orders, then released aliases. Phases are staged, resting and closed. Foreign or unavailable rows return null. Staged cross-swaps use a separate map. [Fill polling][fills] selects the [newest eligible rows per principal][index], merges ascending and takes up to 200. Bursts can leave gaps. Missing fee pairs can mean zero fees or [cache eviction][fees]. |

**Caps.** [32 stages][cap] per beneficial owner across wallet, pools and swaps. The [100-open threshold][evict] counts pools but evicts at most five oldest wallet orders per attempt. [512 resting orders][level] per market, side and price. [Maintenance][ttl] retires eligible wallet orders strictly older than 30 days.

**Disconnect.** Registered owners [arm a 5–86,400 second window][switch]. Zero clamps to five. Null disarms. The three limit variants, bulk, replace, [market][market], [swap][swap], single cancel and cancel-all reset an armed deadline to call time plus window, even on later refusal or after an unswept cutoff. Reads and logout have no effect. At or after cutoff the [heartbeat][beat] runs even under the maintenance brake. It handles [256 due switches][bounds] at most, disarms before one wallet sweep and logs even zero cancellations.

[Staged commitment][commit] exempts post-only. Otherwise refuse cancellation before three seconds, then until the [15-second staging timeout][timeout] if a later dispatch on either involved book remains in flight and is [under 60 seconds old][guard]. A one-shot sweep can miss a committed order.

**Economics.** The [minute tick][tier] rotates two 15-day buckets, samples, then recalculates levels. [Weighted volume][volume] doubles maker volume. Scale thresholds with venue volume, clamped to 1–100%. [L4][bars] also requires ≥20 samples and ≥50% passes. [A pass][uptime] needs backed $500 per side within 1% on one positive-mark market, excluding fresh-shielded quotes. Idle owners decay. Halve counters at 60. The [L4 shield][shield] needs positive resting notional, ≥20% repricing value and price within 2%. For ≤30 seconds, fresh passes use a market stamp newer than dispatch and stale passes use the owner's stamp. Landing preserves newer stamps. Cancellation and kill clear protection.

## Custody baseline

The [book](../exchange/src/spot.rs#L240) matches immediately in price and acceptance order. It retains [128 tickets and 128 fills globally](../exchange/src/spot.rs#L106). [Owner receipts](../exchange/src/spot/query.rs#L99) use stable keys and statuses 1 resting, 2 filled, 3 cancelled, 4 expired and 5 killed. A partial fill can remain resting. [Acknowledgement](../exchange/src/spot.rs#L293) can include a kill. Expiry removes depth before the hold necessarily releases. [Native holds and rates](../exchange/src/spot/units.rs#L39) use full backing and 5/10 maker/taker basis points. Oracle staging, pool positions and L4 privileges are outside this baseline.

## Installed checks and remaining differences

The [maker scenarios](../verification/maker-journey.mjs), [customer controls](../exchange/client/maker-check.mjs) and [loaded conversion](../exchange/test/keep-maker.mjs) extend [trading](../exchange/test/rehearse.mjs#L196), [full-book FIFO](../exchange/test/spot.mjs#L41) and [four-book accounting](../verification/paths.mjs#L74). The following criteria include outstanding cases. See [the release notes](MAKER.md) for what ran.

1. **Batch.** Mix a live quote, invalid row, crossing post-only and funded quote. Check ordered results, holds and FIFO. Try 32 and 33 entries, then two valid rows with one slot left. Preserve cancellation at capacity and avoid unrelated eviction.
2. **Replace.** Bid for two at 101 against one ask at 100. From 250 ckUSDC the buyer has 48.799 free and 101.101 held. Replace with an unaffordable quote. Require 149.90 free, zero held, one preserved fill and a placement refusal. The live path commits cancellation separately from the replacement in one IC message. A failed placement has no durable refusal receipt. Verify fresh FIFO on success, explicit consent to changed terms and no mutation on a foreign or closed target.
3. **Scope and retries.** Give two owners identical keys on two books. Cancel one market, then all, including during pause. Check counts, refunds and untouched payout locks. Lose each response, place another quote and retry the original command. Preserve the accepted placement without cancelling a newer quote or extending a timer. Group retries report how many remaining orders they closed on this call. Reject changed arguments.
4. **J-13.** Choose a five-second deadline. Fill part at four seconds. At exactly five, try the remainder through ordinary matching and [each swap leg](../exchange/src/spot/route.rs#L168) before cleanup. Check depth, receipt, unchanged fills and fees, then one release. Repeat across refresh and restart. Dispatch at one second and refused cancellation at three belong to the staged reference variant.
5. **Switch.** Test both clamps, inspection, disarm, refused-call refresh policy and one-shot cancellation under pause. Delay maintenance past cutoff. Require due quotes to become ineligible before a new match or refresh can revive them. A new unarmed order survives a stale callback. Reconcile free, held, locked and protocol balances per ledger with zero additional ledger sends.

[pin]: https://github.com/dfinity/public-multidex/tree/087d668bfece20ccdc0646e284c55848b8d407ec
[specs]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L14544-L14581
[access]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L7911-L8013
[limits]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L13972-L14071
[admit]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/lib/LiquidityManager.mo#L60-L169
[stage]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L3059-L3098
[bulk]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L14073-L14106
[expire]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L3705-L3741
[post]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L3811-L3835
[iterations]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/lib/MatchingEngine.mo#L197
[remainder]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L4158-L4162
[replace]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L14108-L14174
[cancel]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L18051-L18124
[all]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L14176-L14231
[status]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L14498-L14540
[fills]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L14462-L14496
[index]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/lib/OrderBook.mo#L1235-L1252
[fees]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L460-L465
[cap]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L1359-L1375
[evict]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L1997-L2022
[level]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/lib/Types.mo#L313-L339
[ttl]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L1921-L1967
[switch]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L14233-L14333
[market]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L17246-L17264
[swap]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L17489-L17500
[beat]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L9607-L9622
[bounds]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L442-L454
[commit]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L733-L764
[timeout]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L650
[guard]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L20380
[tier]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L9208-L9258
[volume]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L1337-L1358
[bars]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L1212-L1239
[uptime]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L9311-L9378
[shield]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L1511-L1579
[collar]: https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L13929-L13970
