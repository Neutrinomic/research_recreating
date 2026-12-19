# MULTI/DEX verification record

19 December 2026 · CDK RSX 0.1.5 · TLA+ tools 1.7.4 · Java 21 · Z3 4.15.4

**Design checked.** TLC completed 23 bounded application checks. All 206 witness invocations reached their stated conditions. Each of 104 deliberate faults produced a counterexample to its named property. The CLI reports `design-checked`, `qualified = false` and `implementation = unresolved`. Read the [plan](../proof/verification.toml) for assumptions and [application snapshot](application.json) for input digests, loaded modules, outcomes and example paths.

The [ledger-backed exchange](../../exchange/DESIGN.md) and [historical simulator](SIMULATOR.md) are separate local canisters. The exchange uses five independent ICRC ledgers with valueless test assets. The simulator uses play balances and controller-supplied prices. This record covers mathematical design checks, without installing either canister or moving tokens. The [current contract](../../MULTIDEX.md) governs exchange behavior when it differs from a reference fixture.

## IC and ICRC custody models

The four models below account for **61 witnesses and 36 faults** within the totals above. All four run on the IC target with the ICRC standard and load `ICRules` and `ICRCLedger`. The two history readers in this group use `ICRCHistory`. The withdrawal model also loads `ICCall`, `ICManagement` and `ICInstall`.

| Property | Distinct states | Witnesses | Faults caught | What the check distinguishes |
|---|---:|---:|---:|---|
| [AllowanceSafety](../proof/allowance/README.md) | 767 | 12 | 6 | An owner-approved ICRC-2 pull binds the payer, spender, amount, fee and expiry. Revocation, a fee increase, an upgraded retry and a later refusal cannot silently change the original terms. |
| [DepositSafety](../proof/deposit/README.md) | 201 | 23 | 15 | An authenticated six-block prefix includes two archived blocks. Only the first matching transfer qualifies. Post the net amount once after the sweep, even with a replacement ledger, changed client key or lost reply. |
| [WithdrawalSafety](../proof/withdrawal/README.md) | 7,580 | 16 | 7 | Lock the ICRC-1 amount and fee before sending. A lost response, upgrade, late arrival, changed fee or rejected retry cannot justify an incorrect refund. |
| [CustodySafety](../proof/custody/README.md) | 1,303 | 10 | 8 | Two independent reserves back a partial fill, retained order hold and two payouts. The model checks cancellation during pause, callback rollback, duplicate replies and preservation of uncertain payouts across an upgrade. |

### Two ledgers through settlement

The `NeverRoundTrip` witness in [application.json](application.json) records two deposits and credits, order placement, one fill, a reservation and send on each ledger, then cancellation. The model uses three decimals for both assets and a one-atom ledger fee per transfer. The [local ledger profiles](../../MULTIDEX.md#b-ledger-registry-and-units) use different scales and fees.

1. Bob deposits 1,000 base atoms and Alice deposits 250,000 quote atoms. Both ledgers assign block zero. The ledger identity separates their receipts. Each sender pays the incoming fee separately.
2. Alice locks 202,202 quote atoms. The fill pays Bob 99,950 and adds 75 to each of two protocol accounts. Alice receives 1,000 base atoms. She has 48,799 free quote atoms and 101,101 reserved for the resting bid.
3. Alice and Bob reserve their proceeds for independent payouts. After ledger fees Alice receives 999 base atoms and Bob receives 99,949 quote atoms externally. Cancellation frees Alice’s remaining order hold. Final exchange reserves are zero base and 150,050 quote, covering 149,900 customer quote plus 150 in protocol fees.

**Recovery scope.** The `NeverTwoUnknown` and `NeverMixed` witnesses also allow two lost replies and differing ledger outcomes. The exchange may observe the same unresolved lock before or after an external debit. A later retry refusal alone says nothing conclusive about the first attempt. The custody fixture permits identical dated retries within the profiled deduplication window. The separate withdrawal fixture models one retry and a late first arrival. Eventual completion is unproven.

**Which assumptions apply locally.** The allowance model uses illustrative subaccounts and checks permission to collect a payment. Approval alone never funds trading. The deposit model checks a future subaccount sweep with a symbolic digest and external certificate verdicts. The [local direct route](../../MULTIDEX.md#c3-deposit-by-direct-transfer) checks a specified block on a pinned peer for a payment to the reserve. It has no continuous history indexer. The withdrawal model studies definitive absence using complete trusted history strictly past the last possible execution instant. The [local exchange](../../MULTIDEX.md#c5-withdraw-and-recover) accepts positive payment evidence to resolve uncertain sends. Without it, funds may stay locked indefinitely.

## Earlier application models

These 19 properties contribute 145 witness invocations and 68 deliberate faults to the totals. They cover historical fixtures and proposed extensions alongside shared business rules. The exchange keeps a live remainder fully reserved. The earlier sealed trade below releases a staging hold when the order begins resting.

| Property | Distinct states | Witnesses | Faults caught | What the check distinguishes |
|---|---:|---:|---:|---|
| [ExactTrade](../proof/trade/SealedTrade.tla) | 10,948 | 6 | 1 | One staging hold, partial fill, exact fees and immutable replay. Returning the hold as extra cash on cancellation creates money. |
| [ReleasePolicy](../proof/trade/Release.cfg) | 10,948 | 18 | 6 | Earlier and equal dispatch, live fetch, both valid handles, unknown ID, owner, user deadline, timing one nanosecond before and exactly at each cutoff. Refusal and trap must preserve the chain. |
| [LeavesSeal](../proof/trade/Progress.cfg) | 10,948 | 1 | 1 | A fair clock and fair timeout servicing suffice to leave staging. Removing the fallback allows a cycle while sealed at age 15. |
| [ExactFunding](../proof/funding/README.md) | 16,463 | 10 | 5 | Direct and delegated simulated transfers. Transport completion, beneficiary, certificate verdict, trapped commit and replay against another reservation each have an independent control. |
| [FundedBeforeTrading](../proof/journey/FundedTrade.tla) | 38,359 | 2 | 1 | Ledger evidence and a posted exchange credit precede spending. Starting the trade on transport acknowledgement alone fails. |
| [WalletSafety](../proof/holds/README.md) | 2,444 | 7 | 2 | Two bids and several simulated debits share cash. Ignoring holds or releasing both holds together can violate availability or ownership. |
| [BookPriority](../proof/book/README.md) | 6,918 | 9 | 2 | Price, time, numeric ID, exclusions, funding and visit budget. Reversing the ID tie-break and counting a zero-gross slice both fail. |
| [SeasonFunding](../proof/seasons/README.md) | 2,065 | 13 | 5 | Lost replies, pending reservations, legacy allowance and coordinated rollover. Crediting the full overlap, spending a pending hold, accepting an earlier claim or accepting stale replies before or after a new credit all fail. |
| [DurableReceipts](../proof/receipts/README.md) | 7,876 | 4 | 2 | Two owners share one client ID. A lost acknowledgement survives replay. Removing the owner from the key or generation from cancel resolution violates isolation. |
| [ExactArchive](../proof/archive/README.md) | 575 | 9 | 3 | Prefix storage, growth while sending, rollover and lost replies. Advancing beyond sent rows, trusting a stale response or requiring progress to rotate a full segment all fail. |
| [ConsentSafety](../proof/consent/README.md) | 659 | 12 | 6 | Approved terms, one dispatch, a lost response and caller change. Changing terms, repeated or automatic sends, misreporting failure, crossing sessions and a stale rollback all fail. |
| [ExitSafety](../proof/departure/README.md) | 15,168 | 12 | 6 | A precommitted 5 s deadline is binding during a fetch. No late fills, double refund, silent extension, stale status or fresh action on a retry. |
| [ExitProgress](../proof/departure/none-progress.cfg) | 15,168 | 1 | 1 | With a fair clock and timer, the original order closes even without a new price or a returning client. Suppressing timer service strands it. |
| [SwapSafety](../proof/swap/README.md) | 725 | 9 | 5 | The purchase spends net sale proceeds. Gross budgeting, a lower floor, missing cash-only consent, a partial FOK and surviving a trap all fail. |
| [ProtectiveClose](../proof/reduce/README.md) | 896 | 11 | 3 | At the ordinary cap a separate slot permits a protective close. Ignoring live quantity, omitting the position episode or sharing the cap breaks the rule. |
| [FairRelease](../proof/priority/README.md) | 1,744 | 7 | 6 | Server ticket order survives a restart. Tier or API preference, inclusion at or after the cutoff, ignored cancellation and truncated replay violate the property. |
| [DrainsPass](../proof/priority/README.md) | 1,744 | 1 | 1 | Fair service finishes a frozen cohort. Stopping when depth runs out can leave a ticket staged indefinitely. |
| [CommonStandings](../proof/standings/README.md) | 2,480 | 4 | 7 | Every page order yields the same complete board. Mixing marks, splitting ties, losing retired cash, admitting a seeded account, publishing partial or invalid results and changing the cut on restart fail. |
| [ModeIsolation](../proof/modes/README.md) | 442 | 9 | 5 | Open and ranked holdings, keys, retirement and round rollover stay separate. A stale cancellation cannot act on a later round. |

Counts overlap across runs. For example, the three sealed-trade properties use the same trade graph. A witness is a reachable path and may be checked under more than one property. The three eventuality checks are `LeavesSeal`, `ExitProgress` and `DrainsPass` under their separate fairness assumptions. Neither a resting fill nor eventual funding, archive delivery or recovery follows from these results.

### Why these counterexamples matter

- **Authority after a reset.** Alice places order 1, the exchange resets without changing season and Alice gets order 1 again. A delayed cancellation carrying only the numeric ID can close the new order. Scope it to the venue generation. Replay assumes the generation counter itself cannot roll back.
- **Rounding at the end of a fill-or-kill order.** A first slice of 20 at 0.50 is executable. One more atomic unit at 0.51 has zero gross. A depth estimate that counts it allows a partial trade. The checked rule requires the complete plan to succeed before publishing any slice.
- **A stale reply can pass a balance check.** If the new season already posted 7 but its reply was lost, an old reply for 7 can advance the Bridge without making balances disagree. The model separately checks that the Bridge record and phase stay unchanged on that reply.
- **Archive capacity.** After sending [100, 102), the queue grows to include 102. Accepting 103 drops an unsent row. When 100 and 101 exactly fill a segment, a later `full(102)` must seal it while keeping 102 queued. The successor can then accept 102.

### Earlier simulated funding and trading trace

The `NeverFundedTrade` witness in [application.json](application.json) names the twelve steps. The early-spend control instead reaches `PayLedger → VerifyPayment → SendClaim → StoreFrame → AckFrame` before a credit exists.

1. The player approves the simulated adapter to spend 251 units. The adapter pulls 250 plus one ledger fee. Approval cost one additional unit. The ICRC-3 reader accepts the matching transaction at index 1. Its certificate verdict and digest are abstractions.
2. Reactor delivers a frame. Receipt alone leaves the claim unposted. A successful exchange turn records the 250 credit and consumes the reservation through Rechain. The composed model carries the immutable receipt and ledger into trading. The two balance representations refer to the same deposit.
3. The buyer submits a two-SOL bid with limit 101. Of 250 ICPUSD, 202.202 is held. A later price request releases the order. The seller's one-SOL ask at 100 fills. The buyer cancels the resting unit. Balances end at 149.90 buyer, 99.95 seller, 0.075 vault and 0.075 treasury. The buyer holds one SOL and no reservation remains.

**Counterexample during authoring.** The first draft allowed three recorded actions. TLC reached four when the seller pulled the ask after the fetch started, the buyer's bid rested in full and the buyer cancelled it. The model now allows four and requires this outcome through `NeverMakerExit`. Cancellation of a resting order has no three-second lock.

**Loaded modules.** The combined model exercises ICClock, ICIngress, ICRules, ICCall, Rechain, ReactorFrame, TaktRemote, ICRCLedger and ICRCHistory. Takt and Reactor model one remote operation and a single stream. This fixture abstracts workflow execution and delivery. It supplies no runtime evidence for the exchange’s Takt or Reactor integration. Read the [funding assumptions](../proof/funding/README.md) and [trade bounds](../README.md#what-the-models-say).

## Integer arithmetic

The [per-ledger reserve equations](../proof/reserves/README.md) passed 13 unbounded integer counterexample searches, eight feasible witnesses and nine deliberate faults. The [Z3 report](../proof/reserves/summary.json) lists each query. The balance check operates in native atoms on each ledger. A surplus in a different token cannot cover a shortfall. In the [reserve identity](../../MULTIDEX.md#d-solvency-ordering-and-recovery), a completed debit with an unknown local outcome is a proof observation only. It gives the exchange no additional spendable balance.

- With eight base and six quote decimals, 48.799 free pays 48.798 plus a 0.001 fee while the 101.101 order hold stays intact. During uncertainty the model permits physical custody of either 250 or 201.201, with the same zero spendable quote for this buyer.
- With six base and eight quote decimals, 1,500,015 fee atoms divide into 750,007 for the protocol pool and 750,008 for treasury. Reversing the shares or settling only one side of a trade can leave the reserve totals balanced. Separate recipient and allocation checks catch these faults.

The composed arithmetic path uses two equally sized fully funded orders, one slice and one withdrawal. It assumes correct external evidence, durable deduplication, atomic updates and exact integer operations. Finite-width implementation overflow and ledger-specific codecs need separate tests.

The [portable settlement relation](../proof/arithmetic/README.md) passed 14 Z3 obligations, including conservation of quote and base, nonnegative balances, per-party L0 fees and unchanged balances after rejection. It assumes supplied gross quote and unbounded integers. In the control, rounding the vault share up instead of down preserves total balances but gives the treasury one unit too little on an odd fee. The expected successor, exact allocation and two-fill checks caught it.

The [LP checks](../proof/vault/README.md) passed eight unbounded integer counterexample searches, six concrete feasibility witnesses and four deliberate fault controls. They cover the immediate redemption limit, per-token payout, the amount locked, remaining liquidity, lock rounding and the interior repayment formula. The two-burn bound assumes that aggregate and individual unlocked shares decrease by equal amounts. It leaves preservation of that identity across a rounded multi-owner index open. These Z3 results apply to the formulas and assumptions, independently of TLC.

The [insurance suite](../proof/insurance/README.md) passed eight unbounded integer checks, five concrete witnesses and four deliberate faults. At one fixed cut, two pro-rata claims cannot exceed available cash and splitting a claim into two cannot increase the total. New mint and redemption formulas apply together. The check assumes a controlled ledger and positive starting supply. It gives no guarantee that a holder can recover their original stake.

## Strategic behavior

The [two-player calculation](../proof/incentives/README.md) checks all four action profiles under three policies, both equiprobable arrival orders and unilateral incentives at 501 discrete qualification costs. In the example at cost 0.05, rank-first execution gives both players an incentive to qualify even though both then earn 0.405 each versus 0.450 if both skip. Removing rank priority leaves an incentive from fee discounts below a cost of 0.005. Equal per-role fees remove that particular reward. These values depend on an independent qualifying opportunity, fixed valuations, a level tick, sufficient balances and one scarce lot. The [full review](../../SAFETY_AND_FAIRNESS.md) covers user journeys, contest policies and further tests.

## SDK models

The [separate catalog runs](README.md) loaded all 92 TLA+ modules from the pinned IC export with ICRC and shared RSX definitions. They used all 47 supplied configurations, with generated harnesses and additional cases bringing the totals to 52 positive checks, 21 witnesses and 14 expected fault detections. All 14 exported SMT-LIB files participated in the solver suites. Those results apply to the supplied examples. They do not establish that MULTI/DEX implements every IC service.

## Evidence still needed

For the ledger-backed exchange, compare the modeled transitions against installed behavior on each pinned ledger profile. The models alone cannot establish ledger provenance, authenticated archive and certificate handling, durable recovery of the actual storage layout, solvency under all concurrent requests, measured throughput or suitability for public custody. Reconcile unmatched deposits and uncertain payments individually. The [release gates](../../MULTIDEX.md#g-release-gates) remain separate from this report.

For the historical simulator, the combined journey stops other funding activity at the handoff. Consent, exit, priority, shared-wallet, swap, margin, score, season, receipt and archive checks run separately. No single model connects every concurrent action. The ranked pass assumes assigned tickets. Standings assume a valid snapshot. Equal network access, identity uniqueness and resistance to collusion remain open. See [simulator execution evidence](SIMULATOR.md) for the separate local tests.

Rerun and compare with `bash verification/check.sh --check` from the [app directory](../README.md#reproduce-the-checks). The complete SDK and application reports, TLC traces and solver outputs go to a fresh directory. The checked-in JSON files are compact review snapshots.
