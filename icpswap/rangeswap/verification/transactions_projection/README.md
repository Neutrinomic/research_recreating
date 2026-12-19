# J20 transaction detail

The [private archive contract](../transactions/CONTRACT.md) defines who can read and acknowledge records. The [projection](../../src/book/transactions/projection.rs) answers a separate question. Given an admitted request, what did the pool decide, and which transfers actually completed?

## How to read one record

The outer `transaction` identifies the retained pool slot plus one. The owner request number `record.id` and the completion `sequence` have independent meanings. Use the pool and transaction number together when deduplicating. `created` is the row admission time. A late reply cannot supply the earlier decision time.

The existing operation row supplies the recorded terms, amounts, decisions, command and leg evidence. The decision adds an immutable market snapshot, capped at 64 bytes of value storage. An LP operation adds at most 112 more bytes of value storage. Map keys, indexes and allocator overhead are separate. A pre-conversion decision has no snapshot, even when its last payment settles later. A funding request first decided after conversion receives a snapshot normally. No export reads the latest price or the latest owner of a position.

| Field | Interpretation |
|---|---|
| `owner` | Owner of the request number. This can be an approved spender on a position transfer. An automatic exit uses the recorded position owner. |
| `requested`, `minimum`, `partial`, `expires`, `fee0`, `fee1`, `subaccount` | Admitted terms. An absent subaccount has zero bytes. An explicit all-zero subaccount has 32. |
| `used`, `gross`, `fee`, `residual` | Input spent, gross output, swap fee included in the input, and input left unspent. On a fill or refund, `requested = used + residual`. A declined funding attempt has zero residual. |
| `tick`, `market.tick` | The row's original tick and the market tick at decision. They can differ after a funding wait and refund. `market` contains the exact post-decision square root price, active liquidity, fee tier in parts per million and spacing. |
| `funding`, `output`, `refund` | Legs 0, 1, 2. For an LP operation legs 1 and 2 correspond to token 0 and token 1. Withdrawals and renewals pay the selected asset through leg 1. Pool-credit swaps move internal balances with no transfers. |

For each leg, state zero means no leg. Its asset index is only a routing convention. State 4 denotes payment. The ledger debit is `gross`, the transfer is `net = gross - fee`, and the block, memo and send time identify the executed attempt. Block zero is a valid receipt. States 5 and 6 denote release and dust. On these payout legs `kept = gross` is available in pool credit, `net = 0`, and the quoted fee was never charged. Rejected funding gives no credit. Reserved, sent, disputed and fee-held rows stay out of the archive.

## Position changes

`liquidity` preserves the command fields and the resulting position, order and order state. `order_arg` is the command's original order or expected approval version. `automatic` identifies worker execution. The raw `liquidity` argument means a mint minimum, exact burn or worker generation according to the command. Prices use three little-endian 64-bit limbs. All liquidity quantities use two.

`liquidity.commit.owner` identifies the previous owner, or the first owner at mint. A delegated transfer therefore records the actor, previous owner and destination separately. The snapshot keeps the actual range, pre- and post-operation liquidity, and the approval version after success or immediately before closure. `protocol0` and `protocol1` are that operation's incremental protocol accruals.

| Command | Principal reported | Income reported |
|---|---|---|
| Mint, increase | Desired amount minus excess promised back | Zero |
| Claim | Zero | Entire gross payout |
| Reduce, cancel, automatic execution | Burned liquidity valued at the recorded price, rounded down with the same integer AMM routine used by the pool | Gross payout minus principal |
| Approve, transfer, place order | Zero | Zero |

`value_before` is the full position's principal immediately before the operation, excluding income. Mint has no prior position. `order_input` is the single-sided floor amount at placement. A continuously locked cancellation or execution can recover it at the corresponding range boundary. A failed or disabled order may have been resized after unlocking, so an exit from that state leaves `order_input` absent. Consult the original placement record if available. An unrepresentable optional value also stays absent.

## Local checks

From this directory, set `TLC_JAR` to the inspected local TLC 1.7.4 jar. Use the project SDK and pinned Rust toolchain.

```sh
cdk-rsx proof doctor --design-only --tlc-jar "$TLC_JAR"
cdk-rsx proof check --design-only --tlc-jar "$TLC_JAR" --out-dir ../../target/transactions-projection
cd ../..
cargo test --locked --offline --lib book::transactions
```

The [bounded model](proof/Projection.tla) explored 2,180 states across 16 operation classes. Nine witnesses include deferred settlement, a valid receipt at zero, delegated transfer and cancellation after resize. Each of 11 fault controls violates `Faithful`. The finite model assumes an honest original reducer and models a single request, two payout legs, symbolic market observations, integer amounts and one-unit ledger fees. It does not prove equivalence of every Rust path, ledger behavior, controller custody or capacity.

The native tests execute the pool reducer for both order directions, with and without resize. They also check legacy omissions, high slot memo bytes, refunded payouts and refused funding. The [Wire test](../../src/book/transactions/projection/codec.rs) uses the RSX typed method wrappers with every optional payload present, full principal and vector lengths, and the widest integer encodings. For 100 records the page occupies 87,938 bytes and the echo occupies 87,842. An echo with 101 such records still decodes, so the separate count check matters. A 112-record echo occupies 98,378 bytes and exceeds the 96 KiB request cap.
