# Installed settlement rehearsal

[This scenario](rehearse.mjs) uses a fresh PocketIC instance for the RSX exchange, five separate test ledgers and a ledger-created archive. [The peer setup](ledgers.mjs) verifies [the pinned DFINITY ledger release](../../ledger-fixtures/README.md) and each installed ledger's module hash. The symbols identify local fixtures. Their configured decimals and fees are test inputs. No public ledger account is accessed.

Run from the exchange root with a prepared manifest, PocketIC server 16.1.0, didc, Node 24, npm and curl. Set `POCKET_IC_LIBRARY_PATH` to the required library directory on hosts where the binary needs it. The first run may retrieve the pinned ledger artifacts. Local Candid bindings are generated from the verified release interface.

```bash
npm ci --prefix test --ignore-scripts
export POCKET_IC_BIN="$(command -v pocket-ic)"
report=$(mktemp -d "$PWD/target/installed.XXXXXXXX")/report.json
cdk-rsx test --artifact artifacts/markets/exchange.manifest.json \
  --scenario test/rehearse.mjs --output "$report"
```

The runner records the primary installed module hash and a pass or failure. Test assertions read independent ICRC balances, allowances, block data and the exchange's own receipts and reserve totals. The local installation uses two users and one unauthorized observer. An administrative identity configures the five assets and can pause new risk.

- The ckUSDC and ckBTC deposits each reuse caller key 101 under distinct principals. The 18-decimal ckETH deposit includes a single low-order atom. The test checks the actual ledger approval, transfer fee, spender subaccount, memo, creation timestamp and block before comparing the local credit.
- A separate direct ckSOL transfer moves into the ledger's archive before its claim. The balance remains uncredited until authenticated history matches the sender, amount, destination and memo. A duplicate claim cannot produce a second credit.
- A ckBTC seller offers one token at 100. A buyer bids for two at 101. One trades at 100. The seller receives 99.95 ckUSDC and the buyer owes 100.10 including fees. Of the buyer's 149.90 remaining, 101.101 stays reserved until the unfilled quantity is cancelled. This test exercises immediate spot matching, without the play simulator's staged oracle release.
- The pause leaves cancellation and withdrawal available. A deliberately stopped local ledger causes a transport error and leaves the payout locked. A rejected reconciliation cannot release the funds. After the ledger restarts, the exchange retries the dated transaction and the receipt names its block.
- The parties withdraw the full acquired ckBTC and ckUSDC balances, net of ledger fees. The ckBTC reserve then equals zero. The remaining ckUSDC reserve is the buyer's 149.90 plus the venue's 0.15 trading fee. Every reserve and the two external accounts together must match the corresponding ledger supply.

## Recovery and upgrades

The deliberately stopped ledger tests the transport failure path before execution. [The independent recovery test](recovery.mjs) uses the [IC management canister snapshot interface](https://docs.internetcomputer.org/references/ic-interface-spec/management-canister/) in PocketIC to exercise a committed transfer with a lost local receipt. It takes a checkpoint after preparation, settles the transfer, then restores the disposable exchange alone. The deposit produces a measurable reserve surplus and the withdrawal a shortfall. In both cases an exact retry within the ledger's deduplication window must identify the original block and restore the local posting. The test compares all ledger blocks, external balances and local receipts before and after the retry.

The same-Wasm KEEP rehearsal populates the entire exchange first. It then verifies balances through the previous Wire client and tests payout retries through the upgraded client. Run each check with a fresh report path.

```bash
manifest=artifacts/markets/exchange.manifest.json
reports=$(mktemp -d "$PWD/target/recovery.XXXXXXXX")
cdk-rsx test --artifact "$manifest" --scenario test/recovery.mjs \
  --output "$reports/receipts.json"
cdk-rsx upgrade rehearse --baseline "$manifest" --candidate "$manifest" \
  --scenario test/rehearse.mjs --output "$reports/keep.json"
```

The snapshot test is a controlled loss of exchange state, with no competing operations between restore and retry. It is not a production recovery procedure. These checks do not establish custody safety on live ledgers, independent certificate validation, recovery after the deduplication window, arbitrary rollback safety or schema-changing upgrade compatibility.
