# Transaction export for J20

Assume a pool receives a direct swap and a wallet swap. The pool-credit trade settles immediately. The other trade changes the market and reserves two payments. If one ledger reply goes missing, that payment stays reserved. The public activity stream still shows both committed fills. The private export shows just the completed pool-credit trade. A later receipt can settle the wallet swap after several other operations complete. Its new record carries the earlier market decision, the final legs and the next completion sequence. Earlier exported rows stay immutable.

## Methods and visibility

All methods recheck the current authenticated controller at entry. The existing operational administrator, a creator, an allowlisted wallet and the public Reactor peer receive no new access to private transactions. The management controller list is the authority for this more sensitive channel. Revocation stops subsequent reads and acknowledgements. Existing copies already delivered remain the controller's responsibility. The new methods do not dispatch ledger or application calls.

| Mode | Wire signature | Contract |
|---|---|---|
| Query | `get_swap_record_state() -> State` | Owner, token pair, deployment and progress counters |
| Query | `get_pending_sync_data(limit: Option<u32>) -> Page` | Oldest visible unacknowledged transactions in completion sequence |
| Query | `transaction_archive(after: u32, limit: Option<u32>) -> Page` | Retained rows strictly after the supplied sequence, including acknowledged rows |
| Query | `transaction_checkpoint() -> Checkpoint` | Rechain length and last hash at the original V2 to V3 transition. Zero length and zero hash for a fresh installation |
| Update | `read_transactions(after: Option<u32>, limit: Option<u32>) -> Page` | Replicated equivalent of pending with absent `after`, or retained with present `after`. No writes |
| Update | `prepare_transaction_index(limit: u32) -> State` | Advance at most 100 physical slots of the historical index on this call. No changes under a dispatch pause |
| Update | `delete_synced_data(pool: Principal, creation: u64, records: Vec<Transaction>) -> bool` | Accept up to 100 exact echoed visible rows, atomically clear just their pending flags, preserve the archive. Reject while dispatch is paused |

Read limits default to 100, zero returns no rows and oversize limits clamp to 100. Read-only calls remain available during pause. All quantities are integer units. Use IC Wire principal bytes, numeric `u32` counts and big integer `u64` fields. An input may also be refused by the Wire size limits before method entry.

```text
State {
  pool: Principal, creation: u64, ledger0: Principal, ledger1: Principal,
  legacy_end: u32, legacy_total: u32, scanned: u32, visible: u32,
  completed: u32, pending: u32, acknowledged: u32, paused: bool
}
Checkpoint {height: u64, hash: Vec<u8>}
Page {state: State, rows: Vec<Transaction>}
Transaction {sequence: u32, transaction: u32, record: Detail}
```

The pool identity is always present. An unconfigured pool has anonymous ledgers and creation zero. Registered markets use a positive creation. A seeded local fixture may have known ledgers with creation zero. A transaction ID is the non-recycled physical slot plus one. It is scoped to the original pool. The independently increasing sequence starts at one. Signed request numbers, orders, receipt numbers and position IDs may coincide. None of those identifies a transaction by itself.

For the fields of each parent and leg, see [record detail](../transactions_projection/README.md). [Atomic acknowledgements](../transaction_ack/README.md) covers exact equality, duplicate rows and malicious changes within a batch. [Index bounds](../transaction_limits/BOUNDS.md) covers storage and the 96 KiB request envelope. The [local receiver](../../services/transaction-receiver/README.md) owns the durable cursor and the [operator view](../../services/transaction-history/README.md) reads its protected journal.

## Historical and live order

On conversion let N be the retained row count and M be N minus the number of pending rows. Reserve sequences 1 through M for already settled rows in their physical admission order. Old versions lack a reliable completion order and some exact market and LP data. Preserve their known fields. Leave missing detail absent. The certified height and hash allow an offline reader to recover prior observations by replay from genesis. A previously pending funding that reaches a decision after conversion captures its new decision fields normally.

Scan the historical prefix monotonically, skipping unresolved slots. A historical operation settling after conversion receives a live sequence above M immediately. Mark it until the scanner has passed its physical slot. The scanner skips such a row even if it is now settled. Once all N slots have been inspected, require exactly M historical entries and no remaining markers. Until then only the contiguous historical prefix is visible. The unacknowledged count includes all terminal rows awaiting indexing. At every boundary `pending + acknowledged = completed`. No operations depend on a consumer running. Normal trading and withdrawal retain their own budgets and guards.

Only a transition from unsettled to settled enters the transaction index. One envelope includes the parent and every associated financial leg. A monitor can still see unresolved reservations separately. Market and LP snapshots are captured once, at decision. A reversal that never burns or admits an owner request is not a transaction. Administrative changes, the internal protocol discharge and the dedicated wrong-token and staging recovery store remain separate, as in the [source analysis](ORIGINAL.md).

The sink uses replicated reads, verifies source identity, persists the exact rows under unique pool and transaction keys, commits durably, then acknowledges the original rows. Exact duplicate acknowledgements and empty batches are harmless. A wrong service, creation, sequence, operation or field rejects the whole batch. A repeated ACK cannot remove a new delivery. The consumer may recover missing local history through the retained selector. The pool checks the returned data and trusts the controller's assertion that it was committed. It cannot prove a remote filesystem write.

Keep indexing and ACK progress separate from the financial Rechain record budget. Capture and finalization are deterministic derivatives of the original reducer. On replay restore the historical boundary at its certified cut. A replay without consumer checkpoints can redeliver archived transactions and must not reproduce a ledger effect. Data deletion, delivery from untrusted replicas and guaranteed progress during permanent outage are outside this contract.
