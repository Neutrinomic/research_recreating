# Can players trust a MULTI/DEX round?

19 December 2026 · Simulated assets only · [Product specification](MULTIDEX.md) · [Verification record](multidex/verification/RESULTS.md)

**Recommendation.** Keep open play for exploring the reference economics. Offer a separate, opt-in ranked round if players are to be compared on trading skill. Give entrants equal starting cash, the same cost for the same role, a turn in acceptance order, and one common closing valuation. Display the applicable rules before joining. Do not mix balances, order books, volume, awards or standings across modes.

Three questions drive this review.

1. Can a player tell what they authorized, what actually happened and what remains at risk?
2. Can the venue settle every promised payment together while preserving everyone else’s claims?
3. Can a player gain priority or score just by changing their client, account structure, timing of a withdrawal or page order?

The observations below come from the [pinned public source](https://github.com/dfinity/public-multidex/tree/087d668bfece20ccdc0646e284c55848b8d407ec). The new rules are **proposals for RSX**. The checks exercise designs and arithmetic. There is no live exchange, deployed fix, real custody or prize commitment.

## 1. Follow the player through failure and recovery

### Before a commitment

Show the mode, abbreviated account, wallet or named pool, side, market, units, maximum debit including fees, minimum receipt where applicable, expiry, partial-fill policy and projected free balance together. Mark stale quotes and show when the estimate was made. Every write uses the same canonical payload that produced the confirmation, whether it came from the ticket, an API client or the assistant. Disable unsupported combinations. Keep cancellation and status reachable beside a blocked order.

- **Deposit.** Explain identity binding, public history and the simulated allowance before confirmation. Separate pending, confirmed, credited, held and spendable units. If 7 units were credited but the reply was lost, and 3 more were confirmed, a retry acknowledging 10 can add only 3. Preserve a new pending reservation. Acknowledging a message never creates cash.
- **Assistant.** The reference proposal can display a no-partial instruction that the ordinary limit call cannot carry. A simulation may also show destination language that suggests external delivery. Require a supported typed action or refuse it before asking for approval. “Simulated debit, no external transfer” belongs on every withdrawal surface. Obtain separate consent for forwarding personal context. See `src/frontend/src/assistant.js:193–202,392–433,537–548,1445–1482,1831–1902`.
- **Price and quantity changes.** If the request no longer fits the approved size, fee cap, deadline, destination floor or account, stop before a new commitment. Honor a smaller amount only where the person explicitly accepted that possibility and the receipt gives the exact staged amount. A material change requires a fresh decision.

### An order goes missing

Alice places the [worked order](MULTIDEX.md#12-follow-one-trade-through-the-exchange). The same sequence applies when the assistant proposes it.

| Event | Authoritative economic effect | What Alice should see or do |
|---|---|---|
| Review 2 SOL at 101, maximum cost 202.202 | None | Decline or close before confirming. Nothing sends. |
| Confirm, then lose the tab or response | It may have committed. A staged order leaves 47.798 of 250 free. | “Order unconfirmed. Check status.” Persist the owner-scoped key before dispatch. Never infer refusal from a lost reply. |
| Bob signs in, then Alice returns | An earlier Alice request can still commit. | Bob sees no Alice data. Alice can recover by key. Ignore an older session’s late response even on Alice’s return. |
| One SOL fills at 100 | Alice holds 1 SOL and 149.90 ICPUSD. The remaining unit rests without the staging hold. | Show 0.10 fee, one live unit and its risk. Free cash alone cannot tell her whether the order is closed. |
| Cancel the remainder, lose the reply, then get a current closed receipt and a delayed earlier poll | One fill is final. Cancellation of the open unit returns no extra cash. | Keep “Cancellation unconfirmed” until authoritative resolution. Then show “1 filled, 1 cancelled”. Ignore the older poll. |
| A second seller filled the remaining bid at 101 before cancellation | Both units filled. Alice paid 101.05050 more at the L0 maker rate and has 48.84950 left. | Show both fills and the actual fees. Never claim that cancellation won this race. |

If local confirmation was recorded but the tab died before sending, lookup can be empty. Treat absence as inconclusive while the first call can still commit. Resolve by the actor’s decision, an enforceable validity fence, or an explicitly authorized identical retry. Never create a new command merely to refresh status. Distinguish cancellation of an order from cancellation of a pending proposal.

The [consent model](multidex/proof/consent/README.md) checks the identity switch and stale observations. The [departure model](multidex/proof/departure/README.md) adds partial and full fills. Their combined browser behavior still needs a test.

### A customer replaces a partly filled order

The [local replacement contract](verification/replacements/API.md) requires fresh consent for the **entire new quantity**. If Alice reviews a new bid for two units and the old bid fills one before cancellation commits, she can still buy two more. The first fill and its fee stand. Remaining funds can be reused only after the parent releases them. The successor loses the old time priority, even at the same price, and can execute immediately. Show the prior fills, cancellation and new order separately.

If Alice has 4.99 ckUSDC free and 10.01 held, cancelling makes 15 available. A new order costing 20.02 fails. Pool cash and payout locks cannot cover that difference. Replaying a lost reply after returning 15 from a pool must still show the cancelled bid and failed placement. Otherwise a delayed request could trade money Alice meant to use elsewhere. The [installed races](verification/replace-trade.mjs) exercise both orders of those operations.

The customer should be able to go back and immediately open a fresh review. The previous dialog's delayed close event must neither submit the abandoned instruction nor erase the next approval. The [keyboard check](verification/enter-overlap.mjs) exercises both boundaries. The [restart check](verification/replace-browser.mjs) requires matching account, original terms and receipts before resolving a lost reply. Missing browser storage or a legacy cancellation without a decision remains a recovery limitation.

The [staged option](verification/stagedreplace/API.md) lets Alice replace a waiting order or a resting remainder. If Bo is waiting behind her, replacing must move Alice behind Bo even at an identical price. A round already dispatched when Alice replaces cannot release the new order as a fresh observation. The approved 30-second option separately allows a tighter price from an eligible earlier observation at the stall boundary. A ready release on that market goes first. A waiting approval cannot cancel a later resting order, even if its public ID equals the earlier sequence. Alice must review that remainder again. The [installed trade test](verification/stage-replace-trade.mjs) and [queue test](exchange/src/venue/tests/queue_projection.rs) check the corresponding boundaries.

Priority is measured from exchange acceptance. The exchange cannot guarantee which competing ingress arrives first. Under the [original](verification/stagedreplace/REFERENCE.md) a pending queue can evict an existing order. This local path preserves all other live entries. It can refuse fresh entry at capacity. The 128-slot bound, local price publishers and missing staged post-only orders limit what these checks establish about fairness in a wider market.

The [separate exit](verification/stagedreplace/exit/README.md) uses free funds and a fresh key. When an update has no visible decision, the browser preserves the pending trade even after a confirmed payout. A withdrawal that prepares first can leave too little for the replacement. Its cancellation may still commit. The user must see that risk before withdrawing. A price warning at review uses the displayed book, which may change before release. The [guarded local profile](MULTIDEX.md#review-a-limit-against-the-mark) checks explicit limits once. On replacement it also pins the price round and the best opposite price. An intervening quote at a different best price requires review again. A new maker at the same price can still change depth and queue position. A customer who wants only to exit can cancel without price approval.

**Limits and actual fills.** In [the upgrade exercise](verification/keep-guard.mjs) the mark was 120 and the older ask was 105. The incoming bid of 120 passed the crossing rule and paid 105. This is the maker's authorized price. A bid that meets the admission band does not constrain how far below the reference an old ask can execute. A tighter execution rule would need explicit treatment of resting priority, self orders, partial fills, stale publishers and both swap legs. Never present these checks as protection from all slippage. An authority that controls the test publishers can still restrict which orders are admitted. A halted feed must leave customers able to cancel and withdraw.

### A player leaves a live order

The [reference disconnect switch](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L14284-L14334) makes one wallet cancellation pass. A later fetch dispatched at 1 s can keep a bid locked when a 5 s switch fires. The switch can disarm while the bid survives to the 15 s fallback. A refused manual cancel can also refresh the switch. Closing the page ends neither an order nor a debt.

**Proposed alternative.** Let the player bind a hard venue deadline to the bid at placement. Do not allow shortening it after observing the price. With a 5 s deadline a fill at 4 s stands. At 5 s, the callback, incoming maker match and timeout path must all honor the deadline before executing. A delayed cleanup can keep 202.202 held after a bid is ineligible. Show “Expired, release pending” until the actor releases it. Polls, retries, refusals and logout cannot extend it. A new deadline needs fresh authorization. Keep ordinary commitment locks for earlier discretionary cancellations.

Report separate counts for closed, locked, still open and out-of-scope pool and LP work. Keep protective exits visible. A new explicit expiry policy applies only to orders accepted under it. A general rolling disconnect timer, clock failure and multi-market cancellation remain separate concerns.

## 2. Protect the whole balance sheet

### What the player agreed to swap

A 5% bound on each of two legs does not give a 5% bound on the total result. At marks of 100 for SOL and 10 for ICP, selling one SOL for 95 nets 94.905 ICPUSD after the L0 fee. At 10.50 plus the buy fee this buys about 9.03 ICP, below a requested 9.5 minimum. A change to the anchor at release can widen the difference further. See `main.mo:4681–4689,17743–17755` and `src/frontend/src/main.js:11265–11273` in the source.

Bind the original maximum source, absolute leg bounds, final minimum net destination, partial policy and deadline. Check them against the exact settlement plan before either leg moves. For a proportional floor, require `netReceived × requestedSource ≥ fullSizeMinimum × soldSource` with exact wide products. Apply any absolute minimum as well. Choose the smallest authorized sale that funds the planned purchase. The player can refuse any cash-only fallback. Default to refusal, including when a promised positive floor cannot be met. Offer a separate cash-only alternative only if explicitly reviewed before submission and the agreed conditions for that branch are met.

The [whole-lot model](multidex/proof/swap/README.md) tests fixed minimum outputs. Selling two SOL at 100.10 each nets 199.9998. Buying two ICP at 100 costs 200.20. A gross-proceeds budget silently takes 0.2002 from existing cash, even while the 20 reserved out of an original 25 stays covered. **Conservation and intact holds can both pass while the player spends money they did not authorize.** Check provenance of the debit, fees, outcome and remainder independently. The proportional rule, fractional sizing and live quotes still need implementation tests.

### Margin entry and escape

[The local exchange](verification/pools/API.md) covers debt-free cash only. One owner may return all available pool cash even while new funding is paused. The [reserve check](verification/pool-trade.mjs) includes that cash to detect a one-atom deficit. No loan, debt release, liquidation or financed order is implied.

An [unanswered pool request](verification/pool-missing.mjs) can still execute after an empty read. Bind a new closure confirmation to the original owner, installation and exact request. If funding won, show the immutable receipt and the current balances separately. If closure won, late funding must fail. Preserve the pending request if closing fails. The journal serves a finite population. Every positive pool reserves one record for a full return, separate from the protected withdrawal and order budgets. Ordinary writes, including fresh closures, must respect both reservations.

- A pool top-up and a position opening are separate commits. The reference can choose a fallback pool from the cache and reads the selected market again after awaiting earlier steps (`src/frontend/src/main.js:12109–12155`). Pin the parent instruction and child IDs. After a successful 50 top-up from 250, a switch of account or market must stop the open. On return show 200 in the wallet, 50 in the intended pool and no new borrowing. Reconfirm or withdraw. Never fund twice or guess another pool.
- The [reference exempts closes from load shedding](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L12849-L12859), but the shared staging budget can still be full at 32 ordinary orders. Reserve separate bounded close capacity. Coalesce by owner, pool, market and position episode. Keep repayment and necessary consented collateral-only top-ups serviceable under pressure. A top-up must not implicitly open or enlarge a position.
- Recheck a reduce-only instruction on every execution and re-stage. A two-lot long reduced to one by another fill can sell at most one more. A flat position or a new episode invalidates the old close. Apply the same rule to shorts. The [protective-close check](multidex/proof/reduce/README.md) covers the position arithmetic and one extra slot. The model cleans up a stale instruction on its next service. In the product, invalidate it on flattening or episode change so that the new episode has an immediately usable slot. An accepted close does not create liquidity or stop interest and liquidation. Report debt, collateral, unfilled size and remaining exposure separately.

### Insurance and equal claims

The [reference payout formula](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L16782-L16805) uses virtual offsets on both mint and exit. Consider a loss leaving 20 cash against 200 shares. Two people each have 100 unlocked shares. Both see a quote of 10.44776119. Together the two individual quotes imply 20.89552238 against 20. They cannot both settle at those quotes. Sequential execution pays the first 10.44776119 and the second 9.55223881. Reversing the names reverses the advantage. The cash cap alone protects the pool from overdrawing but leaves a race between holders.

For a **fresh simulated tranche**, test one round of redemptions against one frozen supply and cash balance. Allocate `floor(shares × cash / supply)` to each, 10 each here. Freeze the accepted requests before learning the outcome, check a positive user minimum, and earmark all accepted payouts in one economic turn. Never burn at zero on ordinary exit. Carry fractional residue in a disclosed reserve if the tranche closes. Pay no uncollected arrears. Explain what future yield a burn relinquishes. Preserve claim records on an unresolved loss and prevent new stakes from inheriting a closed tranche’s residue or recoveries.

Changing just the exit formula can make entry and exit inconsistent. The [paired arithmetic checks](multidex/proof/insurance/README.md) use actual supply and booked NAV for subsequent mints, with no unsolicited inflows. They show no immediate round-trip cash gain and no benefit to splitting two same-round requests. A no-gain round trip can still lose value. With 100 shares, zero cash and 100 owed to the fund, depositing 100 would mint 100 shares. Their cash-only value is 50 even after cooldown if nothing else changes. Require a preview of both book and cash value, a minimum share count, a clear treatment of outstanding claims and an explicit choice to accept any immediate shortfall. First issuance, loss ordering, arrears ownership, very small supply and between-round timing need further review. Keep the current tranche rules for current holders. Do not silently convert their shares.


## 3. Does paying for a tier change the game?

The reference gives scarce fresh releases to higher ranks first. It also offers better fees, protection for certain L4 quotes and preferential admission under load. These are benefits for recurring liquidity providers. They make prior activity part of the competition. The original resting book has its own price, time and ID priority. See [tier assignment](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L1290-L1312), [release order](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L4403-L4459) and [fee and volume rules](MULTIDEX.md#8-fees-incentives-and-capacity).

### A two-player game

Alice and Bo each value a single available SOL at 101. The ask is 100. Both orders are funded, equally priced and in the same fresh pass. Either player is equally likely to arrive first. The winner earns a surplus of 0.90 at L0 or 0.91 at L1 after the taker fee. The loser has no fill. Treat the lot as the only opportunity in the game.

Before entering, each player can independently make a 100 maker fill at L0. Assume the scale remains at its 1% minimum, so the resulting weighted volume of 200 reaches L1, and the level tick runs before release. Assume no spread income, inventory change in value or other future benefit. The fee costs 0.05. These assumptions isolate the value of precedence.

**Expected surplus under reference priority**, in simulated ICPUSD. Each pair lists Alice first.

| Alice’s choice | Bo skips | Bo qualifies |
|---|---:|---:|
| Skip | 0.450, 0.450 | 0, 0.860 |
| Qualify | 0.860, 0 | 0.405, 0.405 |

If Bo skips, qualifying raises Alice’s result from 0.450 to 0.860. If Bo qualifies, it raises Alice’s result from zero to 0.405. The same holds for Bo. Qualifying strictly dominates skipping. Both qualifying is the unique Nash equilibrium, yet both would earn more if they could both skip. The two players together give up 0.090 of expected surplus. This is a reason to decouple player progression from execution priority.

| Policy | Gain from qualifying if the rival skips | Gain if the rival qualifies | Equilibrium at cost 0.05 |
|---|---:|---:|---|
| Rank first, tier discount | 0.460 − cost | 0.455 − cost | Both qualify |
| Acceptance order, tier discount | 0.005 − cost | 0.005 − cost | Both skip |
| Acceptance order, same fee per role | −cost | −cost | Both skip |

Use the [interactive comparison](multidex/verification/priority-game.html) to vary the cost and the other player’s decision. The [payoff checker](multidex/proof/incentives/README.md) verifies all four joint choices and unilateral gains for 501 costs from zero to 0.500. A discount alone still makes qualifying attractive below 0.005 in this example. In an ongoing market, repeat fills, inventory risk, queue speed, fees, depth and the value of making a market all change these payoffs. This is an incentive comparison under stated assumptions. It makes no prediction about actual people or collusion.

### A fair turn in a ranked market

1. **Admission.** Apply one capacity policy to web, API, assistant and actor calls. Charge a beneficial owner once across wallet, pools and bulk children. Bound outstanding work per owner and rotate among queued owners during overload. Make the throttle and reason visible. Keep narrowly scoped risk reduction and status available. Test an early small order against a 32-order burst. A bulk request cannot reserve turns ahead of already waiting owners.
2. **Execution.** Assign an immutable server sequence at acceptance. Freeze the eligible set for a fresh dispatch. Persist the cursor across small service turns and restart. Check expiry, funds, cancellation and ownership again before each fill. Keep the existing resting price-time rule. No fee level, UI, internal principal or quote shield may jump the due queue. A new ticket after dispatch waits for a new eligible pass. A permanently eligible ticket behind h entries needs at most h + 1 such visits in that pass, assuming each visit finishes and service continues. It may still receive zero liquidity.
3. **Routes and prices.** Apply the same maker eligibility at a given cut for direct orders, both swap legs and scoring. Reject expired, unbacked and self-owned depth. If stale quotes need protection, make the rule market-specific and equally available to all exposed quotes. A late quote change cannot revoke a previously committed economic decision. Keep operator inventory, pricing inputs and order activity attributable and subject to published rules.
4. **Rewards.** In ranked play, keep one published nonnegative fee per role for the round. Pay no prize for gross turnover alone. Keep performance badges informational. Record at most one observation per owner per distinct minute, combining only simultaneously executable orders per market, net of holds and fees. Ten minutes with both a wallet and a pool must not satisfy a twenty-minute requirement. Sparse samples do not demonstrate continuous liquidity.
5. **Limits.** [The release model](multidex/proof/priority/README.md) starts after ticket assignment. A faster client may get a ticket earlier. Identity splitting, burst admission, simultaneous markets, fallback races, oracle influence, off-venue agreements and owner attribution still need tests and monitoring. Equal access for humans and automation cannot be inferred from equal treatment of accepted tickets.

## 4. What should the leaderboard reward?

### Open play

Retain the [reference signed benchmark](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L15934-L15965) with a clear label. Alice starts with 250, buys one SOL for 100.10 including fees and withdraws that SOL. Her wallet now contains 149.90 cash and zero SOL. Her benchmark is 250 minus the current SOL price. At 100 she scores −0.10. At 110 she scores +9.90 with the same wallet. Show this example before withdrawal. The comparison still tracks the withdrawn asset. Label realized profit separately. If capital is zero, show return as unavailable.

The allowance is valued at admission. Someone admitted with 1,000 SOL worth 100 each can have 150,000 of usable assets when SOL moves to 150. An entrant with 100,000 cash still has 100,000. Both can correctly score zero relative to holding. Equal allowance and equal starting purchasing power are different goals.

### Opt-in ranked round

| Decision | Proposed rule |
|---|---|
| Who participates | Freeze the roster, account ownership mapping, grant amount G, rules version and eligibility at entry. Use identical simulated cash grants at a common start. Late entrants practice until the next round. A verified email alone cannot establish one human per entry. |
| Funding | Use isolated balances and a separate market. No top-ups, cross-mode transfers or discretionary operator funding. Eligible entrants may permanently remove free cash at par. Count each authenticated debit once and reject duplicate credit. Retired cash cannot be spent or re-enter. |
| Leaving | Always allow a player to leave. Clearly explain that an in-kind removal ends ranked eligibility before asking for separate confirmation. Keep normal exits available and resolve outstanding claims. This proposed restriction avoids giving free conversion at a mark outside the executable book. Enrollment must disclose it. |
| Score | Use `equity at close + cumulative retired cash − G`. Deduct all fees, debt and accrued interest exactly once. Keep losses signed. Use conservative non-overlapping claims on common funds. Include no instrument whose liabilities or exit values cannot be reconciled. The first checked round is spot and cash only. |
| Valuation | Preannounce the closing time, event boundary rule, acceptable observation window, quality checks and maximum deferral. Freeze all pages to the same event sequence, roster, balances, marks, interest clock and share indexes. Continue ordinary exits against live state. Allow late delivery of evidence for the original cutoff only. Missing evidence makes results provisional. Void the round under the published deadline if it cannot be reconciled. |
| Ranking | Rank by exact score before display rounding. `rank = 1 + number of eligible scores strictly greater`. Scores 5, 5 and 4 produce ranks 1, 1 and 3. Carry ties across display and recognition cutoffs. A stable secondary order can paginate a tie but cannot award a better position. |
| Disputes | Publish the rule version, closing cut, correction history and decision reasons without exposing private detail. Give each entrant an itemized reconciliation and appeal route. Freeze recognition during unresolved corrections. Operator, seeded and test accounts are ineligible regardless of profile. |

The reference can value [different 500-row pages](https://github.com/dfinity/public-multidex/blob/087d668bfece20ccdc0646e284c55848b8d407ec/src/backend/main.mo#L16068-L16118) at different times. Two identical holders from the worked example can therefore score −0.10 and +9.90 on marks of 100 and 110. The [common-cut model](multidex/proof/standings/README.md) tests both prices, every page order, a changing live price, one retirement, a restart and an ineligible operator. It checks withholding on an invalid cut. It assumes the snapshot itself is complete.

### Recognition changes behavior

Suppose the leader has +10. A trailing player can lock in +8 or take an even chance of +12 and −2. The gamble has expected profit +5 but a 50% chance of winning outright. The safer choice earns more on average but never wins. Equal grants and correct ranking still leave a reason to take more risk if first place is the only thing that matters.

Publish the objective before entry. For a skill contest, keep the raw profit board and report consistency across repeated equal-budget rounds, peak-to-trough loss and forced liquidations separately. Do not rank leverage as skill, advertise guaranteed fairness or automate prizes. Any future prize schedule needs a new incentive review with ties, cooperating players, linked funding, market impact and appeals included.

## 5. Evidence before opening a contest

The [executable plan](multidex/proof/verification.toml) and [results](multidex/verification/RESULTS.md) cover bounded components and mathematical relations. They do not establish that the components, UI and installed actor agree. The following tests should block an implementation from claiming competitive fairness until demonstrated.

| Test | Required observation |
|---|---|
| Two tabs and an account change during approval | No second command, private state leak, wrong-market open or stale success. Recover the first receipt after reauthentication. |
| Deadline, closure and lost replies during upgrade | Preserve queued operations, aliases, holds, timers and original rule versions. Resolve each committed action once, including the last pre-cut fill. |
| Full queues and a changing position | Accept a safe close when ordinary capacity is exhausted. An obsolete protective slot cannot block the next episode. Reconcile wallet, collateral, interest, debt and liquidation separately. |
| Financial reconciliation through shared liquidity | Vary exit order, split size, impairment and delayed arrears. Sum all payable claims against actual assets. No terminal burn can silently lose a claim. |
| Live competition replay | Permute callers, channels, batches, operator volume, pages and restarts. Replay the same accepted economic history to the same scores and ranks. Track wait and refusal by channel and activity level. Investigate differences before launch. |
| Closing evidence or operator intervention fails | Keep results provisional, allow exits and preserve the original cutoff. An override cannot silently change eligibility, drop a liability or reduce a wallet below its holds. |

