# MULTI/DEX

[The RSX exchange](exchange/src/) runs locally in PocketIC with five test ICRC ledgers. **Use test principals and valueless assets only. Public release is on hold.**

- Read [MULTI/DEX verification with RSX](https://rsx-sdk.com/articles/multidex-order-book/) for a comparison of trade accounting and recovery after a missing ledger reply.
- Start with [the local desk](exchange/client/README.md) for trading or [the design guide](exchange/DESIGN.md) for the versioned memory and Rechain reducers.
- See [the specification](MULTIDEX.md), [coverage register](PARITY.md) and [evidence index](results/README.md) for the remaining work.
- The [historical simulator](legacy/README.md) uses `multidex/` and the top-level `client/`. The funded desk lives in `exchange/client/`.

## Fresh checkout

Check the archived v14 report with Python 3.11+ and no network access.

```bash
python3 -B verification/overview/snapshot.py --check --archived
```

For a new local build, install the [pinned tools](exchange/README.md#run-locally). Run the following from the repository root. The first setup fetches dependencies and the [pinned ledger fixture](ledger-fixtures/README.md). All canisters run on PocketIC.

```bash
cd exchange
npm ci --ignore-scripts --prefix test --no-audit --no-fund
node ../ledger-fixtures/pin.mjs
export POCKET_IC_BIN="$(command -v pocket-ic)"
./build.sh artifacts/guard-local
node test/desk.mjs --artifact artifacts/guard-local/exchange.manifest.json
```

The test desk listens on loopback. Closing it discards balances and orders. Keep the new manifest separate from any historical build. Pass the same `--artifact` option to other launchers when using a custom output directory. The [full verification guide](results/README.md) explains which checks need the original checkout and retained artifacts.

## Code map

| To follow | Start here |
|---|---|
| An order from the desk to the book | [Desk walkthrough](exchange/client/README.md) → [canister API](exchange/src/lib.rs) → [engine](exchange/src/engine.rs) → [matching](exchange/src/spot.rs) |
| Keyboard trading and speech at 320 CSS pixels | [Journey and limits](verification/accessibility/README.md) → [installed test](verification/accessibility/events.mjs) → [private AT-SPI reader](verification/accessibility/listen.py) |
| Persistent memory and upgrades | [Owner map](exchange/DESIGN.md#where-memory-and-reducers-live) → [root v14 attachments](exchange/src/root/memory/v14.rs) → [venue conversion from v1 through v11](exchange/src/venue/memory/v12.rs) |
| An order or fill after book compaction | [Permanent IDs](exchange/DESIGN.md#permanent-order-and-fill-ids) → [public tape](exchange/src/spot/query/market.rs) and [private pages](exchange/src/spot/query/archive.rs) → [account export](exchange/test/snapshots.mjs) |
| An action through Rechain | [Joint dispatch](exchange/src/venue/mod.rs) → [venue](exchange/src/venue/reducer.rs), [reserve](exchange/src/reserve/mod.rs) and [maker](exchange/src/maker/mod.rs) reducers → [replay tests](exchange/src/venue/tests.rs) |
| A profile before and after the first credit | [Profile v1](exchange/src/profile/memory/v1.rs) → [local reducer](exchange/src/profile/reducer.rs) → [promotion and expiry](exchange/src/profile/mod.rs) → [Reactor scheduling](exchange/src/profile/timer.rs) |
| A direct swap with ckUSDC | [Review](exchange/client/direct.mjs) → [plan and receipt](exchange/src/spot/route/direct.rs) → [integer checks](verification/direct/math/README.md) → [installed examples](verification/direct-swaps.mjs) |
| A partial swap between two books | [Consent](exchange/client/paired.mjs) → [two-leg plan](exchange/src/spot/route/partial.rs) → [ICP model](verification/sizing/README.md) → [changed-image upgrade](verification/keep-paired.mjs) |
| A local USD reference | [Desk](exchange/client/marks.mjs) → [price reducer](exchange/src/prices/reducer.rs) → [jump policy](exchange/src/prices/breaker.rs) → [upgrade](verification/keep-marks.mjs) |
| Set aside cash or recover an unanswered pool request | [Customer API](verification/pools/API.md) → [ICP funding model](verification/poolfunding/README.md) → [Closure model](verification/poolclosure/README.md) → [Rechain decisions](exchange/src/venue/pool.rs) |
| Replace a waiting or resting order and wait for a later price | [Consent and recovery](verification/stagedreplace/API.md) → [Rechain decision](exchange/src/venue/stage_replace.rs) → [funding and queue position](exchange/src/venue/staging/replace.rs) → [ICP phase model](verification/stagedreplace/phase/README.md) |
| Replace an order immediately after a partial fill | [Outcomes and receipt](verification/replacements/API.md) → [Rechain decision](exchange/src/venue/replacement.rs) → [IC upgrade model](verification/replacementic/README.md) → [browser restart](verification/replace-browser.mjs) |
| A missing ordinary order | [Customer options](verification/closure/API.md) → [ICP model](verification/admission/README.md) → [Rechain decision](exchange/src/venue/seal.rs) → [browser restart](verification/admission-browser.mjs) |
| A stalled price round | [Consent and hold calculation](verification/stall/API.md) → [worker](exchange/src/venue/release.rs) → [effective price](exchange/src/venue/stall.rs) → [ICP model](verification/stallpolicy/README.md) → [installed races](verification/stall-race.mjs) |
| Cancel a single released order | [Order ID and key](verification/orderhandles/INTEGRATION.md) → [caller check](exchange/src/venue/handles.rs) → [ticket and reserve](exchange/src/spot/query/handles.rs) → [browser recovery](verification/handle-view.mjs) → [upgrade](verification/keep-handles.mjs) |
| A staged limit that fills partly | [API and customer decisions](verification/stagerest/API.md) → [release and holds](exchange/src/venue/staging.rs) → [linked order](exchange/src/spot/query/stage_views.rs) → [worked trade](verification/limit-trade.mjs) → [ICP model](verification/stagerest/README.md) |
| A staged fill-or-kill order | [Consent](exchange/client/staging.mjs) → [receipt API](exchange/src/venue/stage_api.rs) → [release conditions](exchange/src/venue/release.rs) → [Rechain projection](exchange/src/venue/staging.rs) → [ICP model](verification/staging/README.md) |
| A payment | [ICRC adapter](exchange/src/ledger.rs) → [Takt posting](exchange/src/workflows/settlement/operations.rs) → [recovery](exchange/src/recovery.rs) |

## Local test scenarios

Use the [local setup instructions](exchange/README.md) to run the desk and tests. The desk starts signed out. Choose a test identity to fund an account. The [price guard report](results/GUARD.md) and [installed observations](results/guard-cases.json) cover v14. The [combined release record](results/local-release.json) still covers v13. The exchange reuses 128 working order slots while retaining closed tickets and fills. A full book of live orders can still block admission. After a missing reply, check the original key. A separate confirmation can close an unused key. An accepted order needs a separate cancellation. The journal and customer capacity remain finite. The [staged replacement report](results/STAGED-REPLACE.md), [immediate replacement report](results/REPLACEMENTS.md), [pool funding report](results/POOLS.md), [order recovery report](results/CLOSURE.md) and [price stall report](results/STALL.md) cover earlier builds.

For price protection on explicit limits, run `POCKET_IC_BIN="$(command -v pocket-ic)" node operations/staged-desk.mjs --guard`. This authorizes a fixed test conversion across four local markets. Review [the price rule](MULTIDEX.md#review-a-limit-against-the-mark) before replacing an order. An approved out-of-range limit can cancel the old order without placing the new one. The ordinary fixtures below leave the guard disabled.

To try **Wait for the next price round**, finish the [local setup](exchange/client/README.md#start) and run this from the workspace root.

```bash
POCKET_IC_BIN="$(command -v pocket-ic)" node operations/staged-desk.mjs
```

This optional [launcher](operations/staged-desk.mjs) supplies fixed test prices on the first desk interaction after each four-second interval. Choose a 15-second review deadline, confirm promptly and refresh staged orders after four seconds. Fill-or-kill either fills completely or returns the hold. A separately confirmed staged limit can fill partly. The remainder can trade until the original cutoff or cancellation. To close just one released limit, choose **Review cancellation by order ID** and confirm **Cancel remainder by ID**. A group cancellation can also close earlier orders. The ordinary `--prices` launcher seeds just one round. Both launchers use disposable accounts on loopback. Closing the launcher discards the installation.

To exercise the **15-second price stall**, use the single-snapshot local launcher and select the separately confirmed 30-second option. Refresh after 15 seconds. With no newer round an extended FOK refunds the entire reserve. A limit can use an eligible prior mark at a tighter price until the customer deadline. A missing or stale reference returns the entire hold. See [the customer example](verification/stall/API.md#receipt-and-recovery).

## Earlier builds and design checks

Earlier builds are documented in the [single-order cancellation report](results/HANDLES.md), [staged limit report](results/LIMITS.md), [funded FOK report](results/STAGES.md), [price report](results/MARKS.md), [paired swap report](results/PAIRED.md), [direct swap report](results/DIRECT.md), [rollover report](results/ROLLOVER.md), [market and account history report](results/MARKETS.md), [operations checks](results/OPERATIONS.md), [maker upgrade](results/MAKER.md), [Neon review](results/NEON.md), [RangeSwap payment comparison](results/ICRC-COMPARISON.md), [Fable review](results/REVIEW.md) and [first recovery candidate](results/RECOVERY.md).

The [product specification](MULTIDEX.md) separates the current custody design from the [pinned original](https://github.com/dfinity/public-multidex/tree/087d668bfece20ccdc0646e284c55848b8d407ec). The [journey inventory](PARITY.md) and [reference tests](reference/README.md) track remaining gaps. The local exchange is not ready to hold public funds.

Read the [core IC and RSX verification results](multidex/verification/RESULTS.md), [payment scheduling assumptions](exchange/proof/scheduler/README.md) and [direct payment model](exchange/proof/push/README.md) alongside the installed test results. Bounded TLA+ checks and solver proofs apply to their stated models.
