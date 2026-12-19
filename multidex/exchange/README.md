# MULTI/DEX on local ICP

This is the ledger-backed RSX application. Operators install five independent copies of the [pinned DFINITY ledger](../ledger-fixtures/README.md) with local accounts named ckUSDC, ckBTC, ckETH, ICP and ckSOL. A trade can use only settled deposits. The synthetic dealer and play balances in the [historical simulator](../multidex/verification/SIMULATOR.md) have no authority over this application.

**Run on a trusted local machine with valueless test balances.** The desk selects PocketIC principals and has no production login. No public ledger, bridge or governance authority is configured. The [specification](../MULTIDEX.md) describes the release gates. The [reference inventory](../PARITY.md) includes upstream journeys still missing here.

Use `node ../operations/staged-desk.mjs --guard` from this directory to start the guarded PocketIC desk. It runs four test price feeds and explicitly authorizes one test ckUSDC per synthetic USD. The [price review](../verification/guard/PLAN.md) checks each submitted limit, including both swap legs. An out-of-band replacement can cancel the original without placing its successor. For an ordinary cancellation, use Cancel directly. The original fixtures without `--guard` have no conversion authority and provide no mark-based admission protection.

See [the memory and reducer map](DESIGN.md#where-memory-and-reducers-live) for direct upgrades from roots v1 through v13 to v14. Venue v12 adds immutable reference-price decisions alongside the existing collateral pools, orders, key closures and settlement state. Three economic reducers share one Rechain dispatch. The [maker controls](client/README.md#maker-controls) add wallet-wide expiry and cancellation, ordered batches and replacement. The [installed maker scenario](../verification/maker-journey.mjs) covers both size boundaries and the last receipt slot.

[Collateral pools](../verification/pools/API.md) let customers move free ckUSDC to a named pool and return it, including a full return while paused. The venue protects one journal entry per funded pool. Cross and isolated modes record the intended policy. Borrowing, opening financed orders and liquidation remain unavailable.

The [ordinary order recovery API](../verification/closure/API.md) resolves an uncertain placement without sending a second order. An empty lookup keeps the instruction pending until its owner explicitly closes the unused key. If the order has landed, recovery returns its ticket unchanged. Test [owner and key isolation](../verification/admission-order.mjs), [browser restart and exit](../verification/admission-browser.mjs), [cost at capacity](../verification/admission-cost.mjs) and [KEEP](../verification/keep-closure.mjs) on local fixtures.

The [desk](client/README.md#choose-a-local-identity) starts with anonymous market depth. The [session model](../verification/session/README.md) and [installed Chromium checks](client/session-check.mjs) cover switching accounts, reconnecting and recovering a confirmed order. The [execution](../verification/execution.mjs) and [conservation](../verification/conservation.mjs) scenarios compare real ledger balances, fees, holds and fills with independent expectations.

The [private profile](client/README.md#your-profile) has a generated name, five confirmed changes, a short ID, join date and recent markets. Only a posted incoming credit protects it from eviction. The [actor tests](../verification/profile-api.mjs), [browser journey](../verification/profile-view.mjs) and [upgrade rehearsal](../verification/keep-profile.mjs) exercise this path.

[Direct swaps](client/README.md#direct-swaps-with-ckusdc) spend a ckUSDC budget or sell a base asset with an explicit minimum output, limit price and deadline. Exact and partial modes use the same local order book. The [eight directions](../verification/direct-swaps.mjs), [browser recovery](../verification/direct-view.mjs) and [upgrade across compaction](../verification/keep-direct.mjs) are checked separately.

[Reference prices](DESIGN.md#local-price-observations) show the local USD indication alongside funded ckUSDC orders. Only configured test publishers can submit readings. Reading a price never authorizes spending. The optional [staged order](DESIGN.md#funded-staged-orders) uses a later accepted price round to decide **when** to try a trade. Your ckUSDC limit and the live book determine execution. Fill-or-kill remains the default. A separately confirmed limit can fill partly and rest until the original deadline.

[Partial paired swaps](DESIGN.md#partial-paired-swaps) sell only what the second leg needs. Confirm an absolute minimum, a proportional minimum and both price limits. If the chosen output fails either minimum the two tickets close with no trade. Selling to cash requires separate consent. The [12 directions](../verification/paired-swaps.mjs), [failed and changed quotes](../verification/paired-edges.mjs), [browser](../verification/paired-view.mjs) and [upgrade](../verification/keep-paired.mjs) use only local test principals.

## Wait for the next price round

Choose a staged fill-or-kill order only if you want to reserve funds now and wait up to 15 seconds for a later round. A buy reserves the limit cost plus the maximum taker fee. A sell reserves the exact quantity. On release the entire order must fill within your limit. If depth is insufficient, the exchange returns the full reserve. Existing immediate orders keep their original terms.

The controller can delay a round and publishers can withhold readings. The desk's `--prices` flag seeds one snapshot at startup. That earlier snapshot cannot release an order on the default policy. Use the [local clock scenario](../verification/stage-clock.mjs) to exercise a subsequent round. Without one, a short order expires at the deadline. The reserve may remain held until cleanup runs.

You can cancel after three seconds unless a later round is in progress on that market. Bulk book cancellation skips staged orders. After a lost reply check `stage_status` with the original caller and key before taking any further action. A missing receipt is insufficient to justify resubmission. See the [staging API and receipt statuses](../verification/staging/API.md).

### Replace a waiting or resting order

Choose **Replace with a staged limit** on a waiting wallet order or a resting remainder. This keeps previous fills. The exchange checks the approved phase, ID, market, side and price epoch. A phase change requires another review. The exchange cancels the parent before reserving the full new quantity. **The original stays cancelled if the new reservation fails.** A successful reservation joins the tail and starts a fresh commitment. Use the [private decision and recovery guide](../verification/stagedreplace/API.md) to distinguish a refusal before cancellation, a cancelled parent without a successor and an accepted successor that has since traded. Immediate resting replacement remains separately available.

### If the next price round stalls

For a separate choice, select the 30-second option in the desk. Confirm the new deadline and the 15-second stall rule. The original methods and existing orders retain their earlier deadlines. With no valid later publication at the first processing turn after 15 seconds, a fill-or-kill order returns its full hold. A limit may fill against other customers and rest at a tighter price until the customer deadline. The reference must be at most 180 seconds old. Missing or unusable data returns the entire hold. You can cancel even during an active collection once the stall time arrives.

For a buy at 12 and a prior reference of 10 the highest permitted price becomes 10.20. A two-unit order that buys one at 10.15 retains 10.2102 ckUSDC for the remaining unit. Cancel by permanent order ID to recover that hold. The original price and reserve remain visible in the receipt. Test the stalled path with the desk's single startup snapshot. Use `node ../operations/staged-desk.mjs` for repeated price rounds instead. Prices use a test-only assumption that one ckUSDC equals one USD.

See the [API and accounting](../verification/stall/API.md), [four-market trade checks](../verification/stall-trade.mjs), [clock races](../verification/stall-race.mjs), [desktop and mobile recovery](../verification/stall-browser.mjs), [full queue](../verification/stall-capacity.mjs) and [upgrade checks](../verification/keep-stall.mjs). No live AMM, borrowing or protected market-maker role is enabled.

## Run locally

Use CDK RSX CLI 0.1.5 matching Cargo.lock, the Rust toolchain in rust-toolchain.toml with rust-src, Node 24, didc, curl, a PocketIC 16.1.0 server, Python 3.11+, Java 21 and TLA+ tools 1.7.4. Use the RSX Profiler build of PocketIC for measurements. Set POCKET_IC_LIBRARY_PATH if required by the host. The scripts use the test package lock and the ledger release digest. Run from this directory.

```bash
npm ci --prefix test --ignore-scripts --no-audit --no-fund
export POCKET_IC_BIN="$(command -v pocket-ic)"
export TLC_JAR="$(realpath ../multidex/target/tools/tla2tools.jar)"
node ../ledger-fixtures/pin.mjs
./build.sh
node test/desk.mjs
```

If using a downloaded JAR, set TLC_JAR to its absolute path. The default artifact directory is `artifacts/guard`. Keep the predecessor artifacts for upgrade rehearsals. To rebuild in a fresh directory, run `./build.sh artifacts/guard-local` and supply the resulting manifest to the test scripts or to the desk with `--artifact`. See [the customer walkthrough](client/README.md) for a funded partial fill, cancellation and withdrawal. Each run discards the previous local installation.

## What to verify

1. Run the [core IC, ICRC and RSX models and arithmetic](../multidex/verification/RESULTS.md) with `bash ../multidex/verification/check.sh --check`. The unbounded integer checks require Z3 4.15.4. The catalog exercise and application properties have separate evidence.
2. Run the following in this directory to check delivery, payment pressure, protected exits and direct claims. The [plan](proof/verification.toml) uses the IC target. The [snapshot checker](verification/summary.py) verifies the loaded modules in TLC logs, inputs, controls and witnesses against the [reviewed results](verification/ic-models.json).

```bash
mkdir -p target
run=$(mktemp -d "$PWD/target/design.XXXXXXXX")
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$run/proof"
python3 verification/summary.py "$run/proof" --check
```

3. Run the following with Chromium installed. The [local check script](check.sh) verifies the manifest and generated Takt workflow, runs native and browser tests and exercises actual canisters. The build-pinned [settlement proof](src/workflows/settlement/prove.sh) checks two interleaved results, one authenticated block per effect, uncertain payout locks and rollback. Qualification remains conditional on authenticated evidence and the implementation matching the model.

```bash
export CHROMIUM_PATH="$(command -v chromium)"
./check.sh artifacts/guard/exchange.manifest.json
bash ../verification/paths.sh artifacts/guard/exchange.manifest.json
./measurement/run.sh artifacts/guard/exchange.manifest.json
```

The [additional local scenarios](../verification/paths.sh) include [price timing](../verification/stage-clock.mjs), [refunds](../verification/stage-exits.mjs), [priority](../verification/stage-priority.mjs), [desk recovery](../verification/stage-view.mjs), [call costs](../verification/stage-cost.mjs) and [KEEP from the price-enabled predecessor](../verification/keep-stages.mjs). The [worked limit](../verification/limit-trade.mjs), [browser](../verification/limit-view.mjs), [capacity](../verification/limit-capacity.mjs) and [upgrade from v8](../verification/keep-limits.mjs) cover partial execution and the remaining hold. The [bounded staging model and arithmetic checks](../verification/staging/README.md) run separately.

| Installed scenario | What it checks |
|---|---|
| [Funding and trading](test/rehearse.mjs) | Five ledgers, archived deposit, partial execution, cancel during a pause, stopped ledger, original payout terms and reserves |
| [Allowance](test/allowance.mjs) and [direct payment](test/push.mjs) | Approval costs, cancellation, revocation, expiry, unassigned payment, claims after admission closes, two different exits |
| [Receipt recovery](test/recovery.mjs) | An independently restored exchange recognizes the original paid block for both directions inside the duplicate window |
| [Repeat withdrawals](test/exits.mjs) | Reclaim a protected slot, preserve prior receipts and resolve both a missing and a paid transfer after the retry window |
| [Reserve shortfall](test/deficit.mjs) | Pause on a confirmed deficit or insufficient exchange balance, keep unrelated customer refusals local and check the exact lower bound |
| [Spot](test/spot.mjs), [cross-swap](test/route.mjs) and [markets](test/market.mjs) | FIFO through 127 slices, paired fill-or-kill, no use of existing cash, candles and stable tape pagination |
| [KEEP](test/upgrade.md) | Preserve balances, locks, open orders and pause. Reject an upgrade with unposted work and resume it once. Also run [both KEEP transitions](test/bridge.mjs) with retired keys and paged recovery. |
| [Desk](client/installed.mjs) | Caller switching, confirmations, direct and delegated deposits, lost replies, trades, cross-swap, payout and private JSON export |
| [Load](measurement/README.md) | Separate ordinary runs and profiles, identical streams at two populations and two burst widths, receipts and ledger checks at capacity |

## Market and account snapshots

The [public market query](src/spot/query/market.rs) supplies the seven chart intervals and anonymous trade pages. The [grouped order book](client/depth.mjs) works from the current depth without sending new queries. The [private history projection](src/spot/query/account.rs) captures owner balances, all four markets, active receipts and a first page of retired payouts in one message. No ledger call or state change is required. Continuations take the same journal revision and an exclusive owner key. After drift, restart the read. A member can infer the venue-wide action count from this revision. A nonmember receives zero. The query uses the current installation’s memory and does not provide certified, off-canister archive proofs.

## Retained trade history

A fresh admission can reuse closed order slots. The working book holds 128 tickets. Resting orders and pending stages together cannot exceed 128. A two-leg swap needs room for both tickets. The [rollover reducer](src/venue/reducer.rs) archives previous fills and closed orders during compaction. Order and fill IDs never change. The 16 seats and private journal still limit total use.

Use `book` for current depth and working records. Query `order_status` by customer key for an ordinary order. Use `my_fill_page` to hold the original upper bound during pagination. A raw `account_snapshot` covers the working book. Read `account_archive` at its revision for older orders and fills. Fetch staged instructions separately with `stage_list`, up to 32 at a time, newest first. Restart if the revision changes. The local desk joins these streams on export.

## Capacity and trust boundaries

* Each owner and key identify one immutable instruction. Successful admission of a ledger reply can still be awaiting local posting. Read transfer_status before spending or retrying. An uncertain debit remains locked unless matched by authoritative evidence.
* Ordinary trading is local. One exchange call dispatches a normal pull or payout. Wallet approval, recovery reads, self-messages and explicit retries are separate costs. [The scheduler model](proof/scheduler/README.md) checks independent physical and logical caps. Its strict local service priority assumes fairness. The host chooses message order.
* Each owner has one protected payout slot per asset after the first 48 general transfers. Replace a terminal payout with a fresh instruction and retrieve the original through `transfer_status(key)`. The active table has up to 128 entries. Use `transfer_inbox` for current owner receipts and workflow state, then page `my_retired_transfers` by exclusive key in batches of up to 64. On KEEP, reconstruct retired keys and consumed payout blocks from the complete private Rechain history. Reopen cost grows with retained history.
* The [ordered recovery path](proof/recovery/README.md) applies to exchange payments only. After the local 24-hour and five-minute cutoff, the caller can scan a fixed prefix in pages of eight. Success requires an exact match or complete absence. The replicated call must follow all sends on the same ordered channel to the pinned first-message ledger. Never use a peer that may apply a payment after that read. Unknown evidence, archive errors and exhausted journal capacity can still prevent progress.
* A [current audit](proof/deficit/README.md) that falls short even after subtracting the gross unresolved payouts pauses new risk. So does an authenticated insufficient-funds reply on a payout. A [per-asset freeze](../verification/freeze/README.md) stops new withdrawals and sends on the short ledger, including retries. The operator must call `repair_reserve` with full backing, no unresolved sends or prepared direct deposits on that ledger. Only after every freeze clears can the operator reopen trading. A manual maintenance pause still permits exits. [Three KEEP stages](test/frozen-keep.mjs) check both causes and independent repair. A successful comparison cannot detect every loss or resolve unassigned payments. Operating a real deficit requires a separate backing and withdrawal policy.
* The private journal has 65,536 entries. The last 1,024 limit admission to recovery work. The [admission budget](../verification/journal/README.md) protects cancellation, terminal decisions, deficit freezes and the first 64 intermediate history pages per unresolved payment. Larger scans need spare capacity. At most eight sends may remain unresolved, six per owner, seven per ledger. The last two global slots are reserved for payouts. No claim of indefinite availability is made. Unused direct tickets and ordinary slots are retained. The shared Reactor schedules expiry. A trading instruction also checks overdue work if delivery is delayed. A refused timer write parks the driver until another relevant mutation or a rebind.
* Public release still needs real sessions, asset and governance profiles, independent reconciliation, tested migration and restoration at capacity and a review of the complete system. Margin, LP, insurance and Earn in the legacy fixture cannot spend these ledger balances.

Large local images use the [PocketIC chunked transport](test/chunked.mjs). The CLI loads the scenario before installation. Its test process extends the two PIC JS install methods for large raw images. The helper requires an empty chunk store, checks each chunk, supplies the original Wasm digest and KEEP mode, and clears the uploaded chunks. The RSX runner independently checks the installed module hash. The helper leaves small and compressed ledger images on the normal transport.
