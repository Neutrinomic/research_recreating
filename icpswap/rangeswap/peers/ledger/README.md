# PocketIC ledger fixture

Install the same Wasm twice with independent Candid `(nat64)` fee arguments, 2 and 3 atoms. The identical display symbols make ledger identity visible in the tests. Each instance has its own balances, grants, injected faults and block log. The pool is an ordinary account holder and spender. Only the test runner should control the ledger.

## Build and check

From `rangeswap/`, use the pinned toolchain with the `wasm32-unknown-unknown` target. The installed check also requires Node 24, the packages pinned in `test/` and a local PocketIC server binary. It starts and stops its own server. The checks were run with PocketIC 16.1.0.

```sh
rustup target add wasm32-unknown-unknown
cargo test --locked --manifest-path peers/ledger/Cargo.toml --target-dir target/ledger
cargo build --locked --manifest-path peers/ledger/Cargo.toml --target-dir target/ledger --release --target wasm32-unknown-unknown
npm ci --prefix test --ignore-scripts
POCKET_IC_BIN="$(command -v pocket-ic)" node peers/ledger/check.mjs
```

The standalone workspace builds `target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm`. The [installed check](check.mjs) verifies each installed module hash, calls both ledgers directly and reads balances, allowances and evidence. It exercises a refused pull, delayed successful pull, fee change, refund, payout with an unreadable reply and a duplicate at block zero. The amounts are specified by the test. The separate [pool scenario](../../test/rehearse.mjs) exercises the swap decision.

The native tests also check time cutoffs, revocation, contention for one staged balance, memo ambiguity, pagination and block links. To refresh the Candid interface and JavaScript bindings after method changes, run the following in `peers/ledger/` with `didc` 0.5.3.

```sh
WRITE_DID=1 cargo test --locked candid_interface
didc bind ledger.did -t js > idl.mjs
```

## Controller controls

| Method | Effect |
|---|---|
| `mint(account, amount)` | Supply fixture balances outside the transaction log. The first approval or transfer gets block 0. |
| `set_fee(fee)` | Change the fee for subsequent transfers and approvals. |
| `set_fault(0)` | Clear the next transfer fault. |
| `set_fault(1)` | Return a final `GenericError` without any debit, grant reduction or block. |
| `set_fault(2)` | Commit normally and return malformed bytes to simulate an unusable reply. |
| `set_delay(n)` | Issue `n` bounded self-calls after committing a transfer and before replying. Try 255 to exercise a delayed callback. PocketIC can execute multiple calls per tick. |

Only the next otherwise valid transfer or delegated transfer consumes the fault and delay. A refusal has no post-commit delay. The controls work independently on each ledger.

## Ledger behavior and limits

Transfers debit amount plus fee and credit amount. An approval pays a separate fee. A delegated transfer consumes its amount plus fee from the grant. Fees reduce total supply. Balances treat an omitted and a zero subaccount as equivalent. Receipts and duplicate identities retain the original fields, including explicitly supplied zero subaccounts. Memos are at most 32 bytes. A supplied creation time must fall between 24 hours before the ledger clock and 60 seconds after it, inclusive. Only timestamped transactions are deduplicated.

`lookup_transfer(memo)` returns a unique committed transfer initiated by the calling principal. A missing or ambiguous match returns an empty option and cannot prove a refusal. `icrc3_get_blocks` serves at most 100 unarchived blocks per page with parent hashes. The local pool must authenticate the configured ledger and verify the full transfer identity. This fixture has no certified tip or archive service and does not advertise full ICRC-3 support.

All state is in memory and retained for the life of this installation. Use a fresh installation to reset it. This fixture has no stable upgrade protocol, retention policy or production deployment support.
