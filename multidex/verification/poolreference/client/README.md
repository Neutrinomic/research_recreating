# Original margin form after a top-up

[J-05 and J-14](../../../MULTIDEX.md#26-journey-acceptance-checks-for-rsx) require the desk to show where funds went, preserve the reviewed account and market, and stop if it cannot identify the precise pool. The [offline replay](replay.mjs) records the behavior of the original MULTI/DEX form at commit `087d668bfece20ccdc0646e284c55848b8d407ec`. These [observations](replay.json) describe the original client. They leave the RSX acceptance checks open.

Alice reviews a market buy of 1 SOL with 5% slippage, a price estimate of 100 ICPUSD and 50 ICPUSD of margin. She has 250 ICPUSD across her wallet and pools. When no pool is selected, the form asks for a cross pool named **Markets**. Its new ID in this fixture is 7. The mock actor refuses the first entry request so that every movement of cash remains separately visible.

| Case | Observed requests and balances |
|---|---|
| `refused` | Funding moves 50 from the wallet to pool 7. Immediately after refusal the form still has 250 and 0 cached. An explicit refresh shows 200 and 50. A manual pool withdrawal restores 250 and 0. |
| `retry` | After refresh, Alice submits 0.5 SOL. The form requests entry once more with no second top-up. The actor acknowledges receipt. |
| `lost` | Funding commits before the actor drops its reply. The form sends no entry request. A refresh and manual withdrawal recover all 50. |
| `account` | Bo becomes active before the funding response arrives. The form asks Bo's actor to open against Alice's pool. The actor refuses ownership. Alice can return, refresh and withdraw. |
| `market` | The selection changes to BTC during the same wait. The form requests 1 BTC using the quantity entered for SOL. The fixture refuses this request. |
| `empty` | A refresh omits the newly created pool and returns no rows. The form stops before funding. A later refresh finds the empty pool. |
| `missing` | The refresh omits pool 7 but returns Alice's older pool 3. The form funds and requests entry against pool 3. After refresh, pool 3 holds 50 and pool 7 holds zero. |
| `both` | The refresh returns both pools with 3 first. The exact match selects 7 for funding and entry. |
| `partial` | Alice starts with 235 in the wallet and 15 in pool 7. The top-up is exactly 35. |

Five comparison runs alter only the extracted code in memory. Requiring a matching creation ID stops the fallback transfer. Rechecking the actor or market stops the corresponding stale request. Ignoring free pool cash raises the partial transfer from 35 to 50. Refreshing after refusal makes the updated balances available immediately. A production design should also bind a session generation across each wait, since a switch away and back can leave the same actor or market selected.

## Reproduce locally

From the workspace root with Node.js 24 and a local checkout at `/tmp/public-multidex`, run

```sh
node verification/poolreference/client/replay.mjs --check
```

Set `MULTIDEX_UPSTREAM` to use another local checkout containing the pinned commit. Running without `--check` prints the JSON. The script uses Git blobs with lazy fetching disabled, checks both source hashes before execution and compares all rows byte for byte. `writes` lists arguments in submission order, including pool IDs and E8 amounts as decimal strings. The balance snapshots use whole ICPUSD. `wallet` and `pool` belong to Alice. Cached values belong to the active form, including Bo during the account switch.

The script runs the original `placeMarginPosition`, pool selection, wallet and position refresh, and pool transfer functions plus the original `money.js` actor wrapper. It supplies test actors, a minimal document, a price estimate and fixed control values. It suppresses background refresh, timer execution and unrelated rendering. The harness explicitly initiates each return, refresh, withdrawal or corrected submission. It checks request arguments and cache state without calling a canister. It cannot establish actual trade acceptance, borrowing, browser timing, authentication or custody safety.
