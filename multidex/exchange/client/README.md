# Local ICRC trading desk

The browser connects to one disposable PocketIC installation. The RSX exchange uses its generated Wire client. The wallet bridge talks to five separately installed copies of the pinned DFINITY ICRC ledger. Asset names describe local test ledgers. The ICP fixture also uses the ICRC ledger implementation.

**Use only on a trusted local machine.** Anyone with local access can select a test identity. There is no Internet Identity login, user signature or public deployment. The process binds only to `127.0.0.1`, checks same-origin requests and rejects stale session IDs. Never expose the port or send real funds to these addresses.

## Start

Run the following from the exchange directory with the matching RSX CLI, Node 24+, `didc`, `curl` and PocketIC on your path. The ledger pin script downloads and verifies the release on first use. Later runs reuse the checked cache.

```sh
npm ci --ignore-scripts --prefix test
node ../ledger-fixtures/pin.mjs
export POCKET_IC_BIN="$(command -v pocket-ic)"
node test/desk.mjs
```

The default manifest is [the local candidate](../artifacts/guard/exchange.manifest.json). To build from source or select a different output directory, use a fresh path.

```sh
cdk-rsx build --locked --out-dir artifacts/desk
cdk-rsx verify artifacts/desk/exchange.manifest.json
node test/desk.mjs --artifact artifacts/desk/exchange.manifest.json --port 4174
```

Open the loopback address printed in the terminal. Stop with Ctrl+C to discard the entire installation. Each start resets balances and receipts.

To try the optional USD indication, use a prices-enabled exchange artifact and add `--prices` when starting the desk.

```sh
node test/desk.mjs --artifact artifacts/desk/exchange.manifest.json --prices
```

This seeds one local collection per market. The synthetic examples include a primary price on ckBTC and ckETH, a fallback on ICP and an anchor disagreement on ckSOL. No live feed, XRC or public ledger is contacted. Without either price flag the fixture starts unconfigured.

### Guarded limits on local ledgers

Use the v14 build and start a fresh disposable installation with

```sh
node test/desk.mjs --artifact artifacts/guard/exchange.manifest.json --guard
```

The local controller activates the guard after publishing a primary mark for every market. Check **Price guard on** above the order form. This profile assumes one synthetic USD equals one test ckUSDC. The desk publishes another round on the next request after ten seconds. Changing publishers or upgrading preserves the guard. If a market has no usable publication or its observation is older than 180 seconds, wait for a fresh one. You can still check receipts and cancel eligible orders.

Each proposed limit must be at least one hundredth of the mark and at most 100 times the mark. When a buy reaches the best ask or a sale reaches the best bid, the limit must also be within 5% of the mark. Both endpoints count. The check includes your own live orders and each leg of a swap. At a mark of 10, a crossing limit of 10.50 passes and 10.50000001 fails. The check applies once at submission. An order can still fill far from the mark at a price within its limit.

For either replacement type, review the publication, best opposite price and range. A changed round, epoch, mark or best opposite price stops the request before cancellation. A changed quantity at that same opposite price can still affect how much trades. If the limit fails the price check, submission can cancel your original order without a successor. Earlier fills stand. Go back to edit the limit or use the separate cancellation control. **Check status** verifies the saved decision and its original price evidence even if the market has moved. A missing receipt leaves the request unresolved.

## Choose a local identity

The desk starts signed out. A public visit starts with an anonymous book read. Opening the chart requests anonymous trade history. Try `#markets/ckSOL-ckUSDC` or the original `#markets/SOL-ICPUSD` link. Both select the local ckSOL market. The calculator shows a maximum hold without submitting. Changing markets, using Back or choosing an account clears those amounts. Open **Account** and choose a test identity. **Guide** provides the twenty original topic routes with local instructions and identifies features that are unavailable here.

On reload choose the identity again. Signing out clears private views and drafts. Open orders, cancel timers, allowances and payments continue independently. Cancel or disarm them first if needed. If startup fails, use **Refresh** to retry. The desk never fills missing data with sample balances.

## Your profile

Select a test customer and open **Account**. The private card shows a generated display name, an avatar based on that name, a short ID and the date the card was created. **Copy principal** copies the full account principal. Two people can have the same display name. Check the principal before any payment.

Choose **Generate new name** to review a change. Each profile allows five changes. Your principal, holdings and creation date stay the same. If a reply is lost, **Check profile** retrieves the saved name without spending another change. An unavailable profile does not prevent withdrawal.

The desk remembers the last market and up to three recent distinct markets. Your saved exchange preferences take precedence when you sign in. If the exchange has no saved selections, the desk tries this account's cache first and guest choices second. Signing in preserves the current market link. Signing out hides the private list and restores guest choices.

Until a confirmed deposit, a profile can expire after seven idle days or be evicted to make room. A prepared payment alone cannot preserve it. A confirmed customer keeps the card even after withdrawing all funds. Restarting this disposable installation still clears the entire exchange.

## Check a cancellation

When a reply is lost, **Cancellation unconfirmed** means that the order might still fill. Use **Check status** for the original order. If a separate payment needs attention, use **Check cancellation** beside the order key. These actions read the book without sending another cancellation. A recovered receipt shows the filled amount, a single execution price when applicable, the cancelled remainder and fees. **My fills** lists each execution.

Only a fresh read showing an open order or an unreleased expired hold enables **Review cancellation**. Review the current remaining quantity and confirm to send a new request. An old tab cannot clear a newer review. Each cancellation has its own recovery record within the selected identity and installation. It never replaces a pending deposit or withdrawal. Local records are visible to other users of the browser profile.

## Try a partial fill

1. As Alice, deposit 250 ckUSDC using the default ICRC-2 method. The review shows 250.002 ckUSDC debited, including the approval fee and transfer fee. The one-request allowance covers the transfer and its fee for ten minutes. A failed pull can still cost the approval fee.
2. Select Bo. Deposit 1 ckBTC. Sell 1 ckBTC at 100 ckUSDC on the ckBTC market using a limit order.
3. Switch to Alice. Buy 2 ckBTC at 101 ckUSDC. One fills at the resting price of 100. The taker fee is 0.1 ckUSDC. The remaining order holds 101.101 ckUSDC.
4. Cancel the remaining order. Alice now has 149.9 ckUSDC and 1 ckBTC available. Withdraw 0.9999999 ckBTC to Alice’s own default account. The transfer fee uses the remaining 0.0000001 ckBTC.
5. For a direct deposit, select ckSOL and ICRC-1. Review and send 0.125 ckSOL once. This costs 0.125005 ckSOL. The exchange reserves a receipt first and checks the ledger block through ICRC-3 before crediting the account. Never send manually.

Alice and Bo each start with 50,000 ckUSDC and three of each base token in their ledger wallets. Cy starts empty. The book, holds, fills and receipts reflect canister state. Press **Refresh** for a fresh ledger balance and book. Trading reuses the last external balance and only changes exchange balances. The bridge serializes local wallet commands and advances the PocketIC clock on requests. This client is unsuitable for throughput measurements.

## Manage resting orders

Open **My orders** and expand **Cancel timer, bulk cancellation and replacement**. Each action needs its own review. The timer status shows the last observed exchange time limit in UTC. Refresh to see the latest state.

- Set a rolling timer for all markets. The review shows the effective delay, clamped to 5–86,400 seconds. Entering zero selects five seconds. Use **Review turning off** to disarm it. Each committed order, cancellation or swap restarts the delay. Refresh, status checks and closing the browser never restart it. When the timer fires it cancels open quantities across markets and turns itself off. Completed fills are final. A timer change or firing invalidates an older timer review.
- Cancel resting orders on the selected market or all markets. The review pins the highest observed order ID. Orders placed after that boundary survive this command. A separate active timer still applies.
- Replace one resting order with a new limit on the same market and side. The original cancellation is final even if placement fails. The new quantity is independent of any additional fills on the old order. The new order loses priority and can immediately take liquidity, even when replacing a post-only order.

If a reply is lost, **Check status** reads the original command result from the local bridge without renewing the timer or repeating the action. The bridge keeps these command results only for this installation.

## Reading a payment review

The wallet checks the pinned fee again before each new payment and rechecks the available wallet balance for deposits. A changed or unavailable fee stops preparation. A failed wallet refresh hides that balance. You can still cancel orders and check receipts. A trading pause permits withdrawals except on assets explicitly listed as frozen.

For a refused, cancelled or proven absent pull, select **Check** beside its receipt, then **Check remaining allowance**. A matching grant can expire for free or be revoked for one ledger fee. Review the amount, expiry, spender subaccount and ledger. A changed balance invalidates the approval through ICRC-2 expected allowance. The ledger cannot atomically check the previous expiration time. If delivery is uncertain, check the allowance again before taking action.

## Direct swaps with ckUSDC

Select ckBTC, ckETH, ICP or ckSOL and open **Direct swap**. A buy spends at most the approved ckUSDC budget, including taker fees. A sale spends up to the approved token quantity. Set the maximum buy price or minimum sale price in ckUSDC per token. Enter a positive minimum for the total output after fees. Only spendable exchange balances count.

**Exact** fixes the buy quantity using the full budget and maximum price, rounding down first for the fee and then to whole token atoms. Better prices can leave part of the budget unused. For an exact sale the full token quantity must sell. **Allow partial fill** can spend less input if the output still meets the minimum. Each fill charges 0.10% of its gross, rounded down separately. A partial buy can leave small amounts unspent due to rounding.

1. Select **Preview swap**. The private exchange quote shows planned quantities, prices and fees in matching order. It estimates the total spend, proceeds, balances and unused input. Expected balances use free funds at preview time, including projected expiry releases. Subsequent activity can still change them. It reserves no funds. Choose 30 seconds, one minute or two minutes from preview. Editing a term, refreshing, switching markets or changing identity invalidates the quote.
2. Select **Review direct swap**. Check the original bounds, account, request key and expiry. A preview showing no fill can still execute if depth changes before submission. Confirm only if the stated limits are acceptable. A review expires after 90 seconds or at the earlier swap deadline.
3. Check the result. A self-cross, failed minimum, insufficient exact depth or no usable fill kills the entire swap. No remainder rests. Settlement and a kill both have final receipts and renew an armed cancel timer. An admission refusal does neither.
4. After a lost reply select **Check status** with the original identity. For older requests, enter the original key under **Direct swap receipts**. A missing receipt leaves the outcome unknown. Checking never resends the swap.

## Exact and partial cross-swaps

**Swap** opens a second form below the active market. Select the market for the asset to sell, then enter the exact sell amount, minimum sale price, exact purchase amount, maximum purchase price and destination asset. Both prices are in ckUSDC per whole token. One `cross_swap` call submits both fill-or-kill orders. The two legs have distinct, linked keys and a common two-minute deadline. A successful sale must fund the entire purchase and both taker fees. The exchange credits any surplus to your free ckUSDC balance. The fee estimate assumes one fill per leg at each stated limit. Actual fees are rounded down per fill at the resting prices.

The browser test tries an empty book first. It then supplies a bid for 0.1 ckETH at 100 and an ask for 0.1 ckSOL at 100. Selling 0.1 ckETH and buying 0.05 ckSOL earns a 4.985 ckUSDC surplus after both taker fees. If either leg cannot fully execute, both orders end without a fill. A swap that encounters your own resting liquidity also ends without a fill. An ordinary crossing order can cancel your resting order to prevent self-trading.

The exact form remains the default. To accept a smaller sale and purchase, open **Allow a partial swap** separately. This route works between any two different non-cash markets.

1. Select the most you will sell, a destination, a minimum sale price and a maximum purchase price. Both prices are in ckUSDC per token. Select 30, 60 or 120 seconds from preview.
2. Set two positive destination amounts. **Absolute minimum** applies to every completed swap. **Minimum for full sale** scales with the fraction of your authorized input sold. With an absolute minimum of 3 and a full-sale minimum of 10, a quarter sale must deliver at least 3 and a half sale at least 5. Even a fraction of a token atom below the required rate fails.
3. Select **Preview partial swap**. Check each projected sale and purchase, each 0.10% taker fee rounded down per fill, and the expected free balances. The preview reserves nothing. The exchange walks each book in price and time order and stops at your own liquidity. It uses only net sale proceeds to find the largest affordable purchase, then sells the smallest quantity needed to pay for that purchase and its fees. Your existing ckUSDC stays untouched. Any unused tokens and surplus ckUSDC stay free.
4. Review the minimums, both keys, identity, expiry and limits. Both books can change by confirmation. If the selected purchase then misses either minimum, the exchange cancels both legs without searching for a smaller swap. No remainder rests. An admitted settlement or cancellation renews an armed inactivity timer. A refusal before admission does not.
5. After a lost response use **Check status** with the same identity. Under **Partial swap receipts** enter the original sale key to retrieve both legs together. A missing receipt is inconclusive. Checking never resends the pair. Selling to cash alone needs a new review. **Open a separate direct sale** starts a blank sale and submits nothing.

## Wait for the next price round

Ordinary orders and swaps keep their immediate matching rules. To stage an order, sign in, open **Wait for the next price round** and select **Refresh staged orders**. This loads balances, the current pricing epoch and your newest private receipts. Choose the market, side, execution policy, token amount, maximum buy price or minimum sale price in ckUSDC, and a deadline 5, 10 or 15 seconds from review. A buy reserves the maximum debit including the fee allowance. A sale reserves the full base quantity and pays at most 0.10% of proceeds in fees.

Review the deadline, pricing epoch, key and remaining spendable amount. A confirmed hold does not appear on the public book. For the 5, 10 and 15 second choices, only an accepted same-market, same-epoch publication dispatched **after** acceptance can trigger execution before expiry. An anchor fallback can carry an earlier observation. It must still be at most 180 seconds old at execution. The USD value controls timing only at ordinary release. Eligible makers set the actual ckUSDC prices within your limit. The default **Fill or kill** policy fills the entire quantity or releases the entire hold.

Choose **Limit** to permit partial fills. Any executable remainder enters the book when released, behind orders already resting at that price. It can trade at the effective limit as a maker for a 0.05% fee until the original deadline. A bid for two ckBTC at 101 reserves 202.202 ckUSDC. After one fills at 100, the account spends 100.1, keeps 101.101 reserved and frees 1.001. Check the original key to see the current order, including further fills. Choose **Review cancellation by order ID** to close just that ticket or **Review cancellation by key** to use the original request. A key and an order ID can share a number and refer to different orders. The group cancellation control can affect earlier orders too.

Review the order ID, request key, remaining size and held balance together. Another fill can reduce the amount that comes back before the cancellation commits. Earlier fills are final. If a reply is lost, check the original key on the same account. Verify the linked order ID and resulting hold before reviewing a new request. An older installation can offer only the key action.

### Optional 30-second stall policy

After **Refresh staged orders**, compatible builds offer **30 seconds · Allow stall policy**. This changes what can happen if the price service stalls. The desk resets the choice to 15 seconds after submission. Existing orders keep their original policy. Review promptly. The exchange must receive this instruction with more than 15 seconds left before the deadline.

The deadline runs from review. The stall threshold runs from acceptance. If a valid later publication is available before the worker decides, it can still trigger the usual execution at your submitted limit. Otherwise, starting 15 seconds after acceptance, the worker may decide as follows.

- **Fill or kill** returns the entire reserve without sending an order to the book.
- **Limit** uses eligible customer orders and the same market's prior primary or anchor reference, at most 180 seconds old. The test assumes 1 USD = 1 ckUSDC. A buy is capped at 102% of the reference rounded down to eight decimal places. A sale has a floor of 98% rounded up. Your tighter limit wins. An unusable reference or unrepresentable price releases the entire reserve.

For example, buying two ckBTC at 12 holds 24.024 ckUSDC. A prior reference of 10 tightens the effective limit to 10.20. If one fills at 10.15, the cost including the fee is 10.16015. The order keeps 10.2102 for the remaining unit and returns 3.65365. Closing that remainder returns another 10.2102 if no one fills it first. Check **Submitted limit** and **Effective limit** in the receipt. The activity CSV keeps the submitted limit in `price` and adds `stage_policy`, `decision_source` and `effective_limit` for these receipts.

The local controller and publishers can withhold a round. The `--prices` flag seeds one initial collection. It can supply a prior reference for a 30-second order. For later local rounds run `node ../operations/staged-desk.mjs`. This fixture publishes on the next desk interaction once four seconds have elapsed. Refresh before the deadline.

### Cancel or recover a staged order

Select **Check** beside a staged order or enter its original key. A held receipt offers **Review cancellation**. While waiting, the first 3 seconds are committed. A later round in flight also blocks cancellation until 15 seconds after acceptance. At that threshold cancellation can win before a stall decision. After release the remaining limit quantity can be cancelled even during a new round. A competing fill is final. A missed deadline, disconnect cutoff, pause or pricing epoch reset invalidates a waiting hold. Delayed cleanup can keep funds reserved beyond the execution deadline. Check the latest receipt before relying on the refund.

On a released limit with funds still held, **Review cancellation by order ID** targets one public order. Confirm that the order ID and original request key appear together under the right account and market. They can be different numbers. **Review cancellation by key** targets the same order through the original key. Older installations support the key option alone. Bulk cancellation can also close earlier orders.

If another half ckBTC trades at 101 before the cancellation in the example above, the amount still held drops to 50.5505 ckUSDC. **Returned on close** shows that amount once closure commits. **Released reserve** includes earlier price and fee savings, for a total of 51.57675 ckUSDC. An expired order can still show a hold until cleanup.

When an ID cancellation loses its reply, **Check status** reads the original request key and verifies the linked order ID. An unresolved payment keeps its own recovery controls. In that case select **Check cancellation** beside both order numbers. A mismatched receipt leaves the warning in place. If the order is still open, review the cancellation again in the tab where you checked it.

After a lost reply, reopen the same identity and use **Check status**. A missing receipt does not establish failure. The browser never resubmits an order or cancellation automatically. Private history retains the original reserve and any release evidence. Count fees once under fills.

## Read a market

Select **Check USD reference** beside the book, signed out or signed in. This reads one public snapshot for the selected market. The test principals simulate eight sources and a separate anchor. They establish neither independent ownership nor live USD prices. **Orders execute in ckUSDC.** No USD conversion is implied. Reading the reference cannot populate a ticket, release an order, change a fee, price an account or move funds.

The published indication keeps its own observation time, dispatch time and application time. Its age is measured at the displayed snapshot and flagged as aging after 60 seconds. A pending jump has not replaced the published price. A weak primary can fall back to a strictly newer anchor no more than 180 seconds old. An anchor warning above 300 basis points is informational and disappears after 600 seconds. A failed or stale collection can leave an older indication in place.

**Decision** uses the inputs present at close. **Latest** includes later replies, which cannot revise that decision. Each row distinguishes an absent reply, explicit failure, trimmed reading or included value. Kraken is grouped under USDT even though the original feed requested USD pairs. The quality gate uses unrounded dispersion. The displayed whole number can look acceptable when the actual value just exceeds 50 basis points. The gap is unavailable if either currency group is missing. Gaps above 100 basis points have a divergence notice.

Select **Check USD reference** again to read a new snapshot. The desk never polls. After 120 seconds the per-source round expires and the last accepted indication can remain visible with its age. A failed read clears the panel. Changing the market or identity discards any outstanding response.

**Chart and recent trades** loads when opened. Choose an interval from 1 minute to 1 week. Inspect candles with the arrow keys, Home and End or tap a bar. A gap represents time without trades. Base volume is the token quantity. The rolling 24-hour volume sums each execution’s settled ckUSDC amount. When that window is empty the last price stays visible and the change is unavailable. The first 12 trades are newest first. **Show older trades** uses the same snapshot with no further request.

**Group prices** combines nearby levels for one pair. Exact prices and cumulative quantities are the defaults. The spread uses the actual best bid and ask. Touch a range to copy the best price in that row. Touch a size to copy it and the worst price included. Inspect the selected side before reviewing an order. Grouping and copying do not send orders or change the side. A resting order and a replacement can use 5 seconds, 1 or 5 minutes, 1 hour, 1 day or no time limit.

## Review a private account

Open **Account activity and changes** to see balances, fills and transfers, including older withdrawals. Compare native quantities with sign-in or the last view closed for 30 seconds. A move between free, held and locked balances leaves the total unchanged. Switching identity clears the comparison. Filter by asset, activity, search text or inclusive local dates. The activity CSV and JSON include all matching rows across pages. Transfer times describe creation, and statuses are as of the snapshot.

**Download my history** saves the entire private JSON file including the selected principal, exchange, five balances, four markets, owner orders and fills, and recovery progress. One actor query captures the account and up to 64 older withdrawals. The desk adds older orders and fills in pages of up to 64 each. Continuations require the same caller and journal revision. If another action commits while paging, discard the incomplete result and request a fresh history. Recovery hints are advisory as of the initial read. Members see a coarse venue-wide change counter. External wallet activity and approval fees are excluded. Values are decimal strings in native token atoms, E8 prices and quote-atom fees. Keep the download private even after stopping the local installation.

## If the connection drops

For orders and swaps, confirmation saves the terms locally before sending. A failed save stops the submission. A reply can be lost after a trade has already settled. Reopen this installation in the same browser, select the original identity and choose **Check status**. Checking never resends. An empty lookup keeps the instruction unresolved, even if no update reached the venue. Transfer recovery also uses the on-chain inbox.

Tabs in one browser profile share a pending instruction for each local installation and customer. The desk uses the Web Locks API to check the slot and save new consent before sending. A competing review closes when the first tab saves an instruction. Checking an older key cannot clear a newer one. A blocked or failed save stops the new submission. This coordination covers the local origin only. Other browsers and devices need independent protection.

Confirmed requests use local storage while awaiting acknowledgement. A selected receipt or returned deposit block can also use session storage. Anyone who can access that browser profile may read them. Clearing storage, using private browsing or changing the origin may lose the key. An installation discarded with Ctrl+C cannot be restored by a browser receipt.

The tab stores the original request key separately for each test principal and installation. **Check status** reads the receipt without sending money again. To find an older receipt, enter the original request key in **Transfer history**. A prepared pull or withdrawal can be cancelled before dispatch. For a direct deposit, a known block number stays pinned. If the exchange has an unpaid ticket and the gateway lost the payment reply, select **Verify ledger block** and enter the index from the original wallet receipt. The exchange checks the saved sender, amount, fee, timestamp, memo and ledger. A wrong index leaves the ticket pending without a new payment. Never send the deposit again. A review expires at 90 seconds or the instruction deadline, whichever comes first.

For a dispatched withdrawal or ICRC-2 pull whose outcome is uncertain, use **Verify ledger block** immediately if you know the original block index. If **Retry once** appears, review the original terms, including creation and expiry. Confirm only to repeat the identical dated instruction. The retry cannot approve again. The owner inbox restores open tickets after a reload and identifies a queued posting. Select **Check** to focus another durable receipt. If you have no block and no retry is available, follow these steps.

1. Keep the installation running. Refresh after the UTC time shown, strictly more than 24 hours and five minutes from creation. Elapsed time alone cannot release funds.
2. Select **Scan history** and confirm one page. The canister reads up to eight ledger blocks per step. It fixes the ledger length at the start and checks forward from zero. The browser only supplies the original key. It cannot choose a cursor or destination.
3. Use **Scan next page** to continue. If a reply is lost, **Check status** retrieves the saved progress. A missing page, a gap or an unavailable archive leaves the outcome unresolved. The desk never resubmits the payment automatically.
4. A confirmed transfer shows the matching ledger block. A **Proven absent** receipt means the canister checked the entire required history without finding the transfer. An absent withdrawal makes the full amount and fee spendable again. An absent pull adds no exchange balance and the approval fee may still have been charged.

If an ordinary order has no receipt after a fresh check, review the option to close its unused request key. Confirm the original identity, market, side, quantity, price, deadline and key. Closing an unused key is permanent. A late placement can no longer trade. If the order got there first, the exchange returns its ticket. Cancel a resting order separately. A lost closure reply requires a fresh status check. Neither lookup nor restart places the order again.

Only use that option for the original ordinary order. An account can close up to 128 unused keys. The exchange may also refuse a closure when it must preserve journal space for active obligations. If there is no definitive result, keep the original terms and key. New submissions in this desk stay blocked. Stopping this local process discards the installation.

## Check the desk

The browser scenario uses a fresh installed exchange and five ledgers with in-memory web requests. It exercises review and back, duplicate protection, lost replies, caller isolation, exact 18-decimal amounts, a partial fill and cancellation, withdrawal and receipt checks. For a direct deposit, the test stops the local ledger after payment, loses the browser reply and advances PocketIC time by 601 seconds. It checks for zero credit before reconciliation, then verifies one matching block and one credit. It also checks successful and unfilled swaps, recovers a lost swap reply, compares populated and empty private exports, checks that spot orders avoid extra wallet balance reads and checks for horizontal overflow at five viewport widths.

The withdrawal recovery test stops the ledger during dispatch, checks the locked balance and switches to another caller. It advances the IC clock, loses a scan reply and reloads the tab. An unrelated transfer extends the ledger during the scan. The test checks the original history length, the exact release of principal and fee, and unchanged external wallet and reserve balances.

```sh
node --test client/*.test.mjs
export CHROMIUM_PATH="$(command -v chromium)"
node test/desk.mjs --test --output "$(mktemp -d)/desk.json"
```

The test package pins Playwright Core. Set `PLAYWRIGHT_PATH` only to select another compatible installation. The manual desk does not require Chromium. On systems with a custom PocketIC library location, also set `POCKET_IC_LIBRARY_PATH` as required by the local runner.

## Maker controls

Open the maker panel to review a rolling cancel timer, replace an order or cancel a bounded group. The timer is wallet-wide and applies to all four books. It survives closing the desk. A successful new order, swap or cancellation extends the window. Polling, a duplicate, a failed order or a passive fill leaves it unchanged. An individual hard expiry can always end a quote earlier. Delayed timer delivery can delay the visible refund.

Replacement first cancels the original. The new plain limit can trade immediately. If placement fails, the cancellation stands. Group cancellation stops at the last ticket number reviewed. Check the original and new keys after a lost response before sending new terms. A missed disarm acknowledgement warrants a fresh timer read.


## Set aside cash in a pool

Sign in with a local test account with settled ckUSDC. Open **Pools** and expand **Collateral pools**. Create a pool in cross or isolated mode. The name is private. Compare the ID as two pools can share a name. The mode cannot authorize a trade. There are no leveraged positions or loans in this build.

Fund 50 from a wallet with 250 available. Confirm that the wallet now has 200 available and the selected pool has 50. Existing order holds and withdrawal locks cannot be transferred. A transfer below 10 must use all remaining available cash. Return any positive free pool balance to your wallet, down to a single atom. Neither direction calls a ledger or charges a fee. Withdrawing to the external test wallet is a separate action.

If a reply is lost, stay with the original account and check the pending request before continuing. A missing pool in a cached list is insufficient to identify where the cash went. Recover the exact receipt. Changing market, owner or installation requires a fresh review. See the [API](../../verification/pools/API.md) and [browser checks](../../verification/pool-browser.mjs).

An empty lookup leaves the outcome unknown. Review the original terms and confirm closure of that exact key if you want to prevent delayed execution. Check the resulting receipt. If the operation already committed, the receipt shows the original result. A closed key can never be reused. If closure fails or its reply goes missing, keep the pending request and check again. A new review is required for a separate cash return.

### Checking a replacement after a lost reply

Keep the same local desk origin, browser storage, exchange and test customer. Reopen the pending request and check its outcome. The desk compares the private decision with the saved terms and the parent and successor tickets. A refused successor can leave the old order cancelled. Its request key is spent. Inspect released funds and the current book before authorizing any new order. Missing or inconsistent evidence leaves the request unresolved. An older installation cannot reconstruct a refusal from a cancellation alone.

### Replace with a staged limit

Check a waiting stage or select a resting wallet order under **My orders**. Choose **Replace with a staged limit**, enter the full new quantity and limit, then choose 5, 10 or 15 seconds from review. The 30-second option separately authorizes the stall policy. Review the original phase, remaining quantity, wallet hold, price epoch and deadline. Switching from waiting to resting requires fresh approval. The existing immediate replacement action stays separate.

**A failed new order can leave the original cancelled.** The exchange retains a private decision under the new key. Check that decision after a lost reply. A parked successor can already have filled or expired by the time you read it. Inspect the current stage and any released ticket before taking another action. Missing or inconsistent evidence leaves the request unresolved. Keep the same origin, browser storage, exchange and test customer when reopening. See the [API and recovery rules](../../verification/stagedreplace/API.md).

### Withdraw while a staged replacement is unanswered

If the desk cannot verify a staged replacement, check the original key first. An empty decision can mean the request never arrived or that the update has yet to run. The desk keeps the warning and blocks a second trade. You can separately review a withdrawal from **free funds only**, using a different key. Review the asset, destination, amount and ledger fee. A withdrawal that prepares first can leave too little for the replacement. The parent can still be cancelled in that case. If the replacement commits first, the exchange checks the remaining free balance again before locking any payout.

After a lost payout reply, check the withdrawal separately. A verified payment clears its own warning. The trade still needs its own decision. Preserve the same local desk origin, browser storage, exchange and test customer. Losing both the local intent and the server record may leave no way to recover the original terms.
