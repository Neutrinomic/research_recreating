# Two local ICRC ledgers

This acceptance fixture installs two instances of DFINITY’s [ICRC Ledger Suite release of 9 March 2026](https://github.com/dfinity/ic/releases/tag/ledger-suite-icrc-2026-03-09) in a disposable PocketIC instance. Both run the standard 64-bit ledger. Both create their own archives. All principals, initial balances, fees and timestamps in [the test](acceptance.mjs) are local fixtures. There is no exchange, external asset, wallet, live transaction or public deployment in this test.

## Run

From this directory, execute `./check.sh`. The [runner](check.sh) needs Node 24, npm, curl, didc and PocketIC server 16.1.0. The recorded runs used didc 0.5.3. Set `POCKET_IC_BIN` to an absolute path if the binary is absent from PATH. The runner uses [the locked PocketIC client dependencies](../multidex/test/package-lock.json), disables npm installation scripts and puts generated bindings and dependencies in a temporary directory. Node and npm may warn about deprecated transitive DFINITY packages in the test client.

The runner requires an initial download of the ledger artifacts and npm packages. It compares all observed values with [results.json](results.json) and exits unsuccessfully on any mismatch. Fresh-download and cached runs both reproduced the same file. All downloaded ledger binary files stay inside the ignored `.cache/` directory. Generated local canister IDs only identify this reproducible test instance.

To fetch and verify the release without running PocketIC, use `node pin.mjs`. Its JSON output should match [release.json](release.json). The [pinning script](pin.mjs) checks the following before a ledger is installed.

1. The release [Wasm](https://github.com/dfinity/ic/releases/download/ledger-suite-icrc-2026-03-09/ic-icrc1-ledger.wasm.gz), [Candid interface](https://github.com/dfinity/ic/releases/download/ledger-suite-icrc-2026-03-09/ledger.did) and [SHA256SUMS](https://github.com/dfinity/ic/releases/download/ledger-suite-icrc-2026-03-09/SHA256SUMS) must match pinned SHA-256 values taken from the [release metadata](https://api.github.com/repos/dfinity/ic/releases/tags/ledger-suite-icrc-2026-03-09). The interface and compressed Wasm must also appear in that checksum file.
2. The [commit-specific DFINITY mirror](https://download.dfinity.systems/ic/cf41372e3d4dc1accfe2c09a7969f8bddc729dc1/canisters/ic-icrc1-ledger.wasm.gz) and [Candid source](https://github.com/dfinity/ic/blob/cf41372e3d4dc1accfe2c09a7969f8bddc729dc1/rs/ledger_suite/icrc1/ledger/ledger.did) must match the pinned digests. The uncompressed Wasm must match its additional digest.
3. The Wasm's embedded `git_commit_id` must equal `cf41372e3d4dc1accfe2c09a7969f8bddc729dc1`, and its embedded `candid:service` must match the published Candid file byte for byte. The runner generates the local JavaScript bindings from that verified interface.

These checks establish agreement with the pinned published artifacts. They do not independently reproduce the source build or verify a publisher signature. See also the [ICP guide to local test ledgers](https://docs.internetcomputer.org/guides/digital-assets/ledgers/).

## Acceptance cases

All quantities below are integer ledger atoms. The fee amounts and decimal counts are parameters chosen for this test.

| Ledger | Decimals | Starting atoms | Fee | Direct transfer | Delegated transfer | Recipient balance | Final supply |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| LOCAL8 | 8 | 10,000,000,000 | 10,000 | 100,000,001 | 200,000,003 | 300,000,004 | 9,999,970,000 |
| LOCAL6 | 6 | 100,000,000 | 10 | 1,000,001 | 2,000,003 | 3,000,004 | 99,999,970 |

- **ICRC-1.** Each payer transfers to a nondefault subaccount. A wrong fee returns the expected fee and preserves balances. Each ledger charges three fees in total for transfer, approval and delegated transfer. With no fee collector, supply falls by those fees.
- **ICRC-2.** An approval names a dedicated spender subaccount and an expiry. A stale expected allowance and a transfer that leaves no room for its fee both fail. The successful delegated transfer consumes its amount plus its fee. After 121 simulated seconds a fresh pull fails on the expired allowance.
- **ICRC-3.** Each ledger returns IDs 2 and 3 locally and directs the caller to a listed archive for IDs 0 and 1. The test checks block IDs, typed transaction fields, accounts, subaccounts, memos, amounts, fees and timestamps. It repeats the checks after upgrading each ledger to the same Wasm.
- **Recovery.** Exact ICRC-1 and ICRC-2 retries preserve the original timestamp and memo. Before and after the upgrade, each retry returns the original duplicate block ID without changing balances, supply, history length or remaining allowance. Identical block numbers occur on both ledgers. Reconciliation must keep them scoped to the ledger.
- **Isolation.** The two principals trade places as sender and recipient on the second ledger. Operations on one ledger preserve balances on the other. The receiving default accounts and spender balances stay empty throughout.

## Limits

These tests exercise local ledger behavior only. There is no independent validation of a certified block chain, production ledger configuration, exchange-side deposit recognition, withdrawal recovery after the deduplication window, cross-ledger atomic settlement, inter-canister caller authentication or real-money custody assurance. An installed ledger test by itself cannot establish those properties.
