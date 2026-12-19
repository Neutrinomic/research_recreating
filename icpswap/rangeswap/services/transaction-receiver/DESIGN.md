# J20 private transaction receiver

The operator selects a trusted network, original pool and creation, ordered ledger IDs, an approved pool image and a controller identity. A dedicated journal belongs to this stream and principal. A replacement controller starts its own copy from sequence one. This receiver is independent of the public catalog, Reactor transport acknowledgements and wallet settlement.

## Recovery example

An ordinary withdrawal and a renewal can have the same owner request number. Transaction 2 settles before transaction 1. The replicated pull returns settlement sequence 1 for transaction 2 and sequence 2 for transaction 1. A page is stored in settlement order with a unique lookup by physical transaction ID. If the receiver dies before committing both records, its next run repeats the page. If it dies after committing but before confirming the acknowledgement, it compares the same records with replicated retained history and repeats the exact acknowledgement. A second consumer's previous acknowledgements cannot cause a gap in its copy.

## Contract

- A controller can request one bounded index preparation after upgrade. Unindexed work remains outstanding. The receiver pulls finalized records through the replicated retained-history method and uses its own confirmed cursor. It cannot infer completion from an empty pending list.
- Validate stream, approval, ordered sequence, transaction uniqueness, settled legs and exact encoding. Retain the supplied facts, including receipt index zero and both withheld and kept quantities. A missing legacy observation remains absent.
- Store the full page in one durable local transaction. A callback failure or interrupted acknowledgement never authorizes deleting a receipt or skipping a record. Only a fresh source reply that matches the saved records can lead to another acknowledgement.
- The only updates this adapter can request are source indexing, replicated archive reads and exact acknowledgements. There is no signing of settlement actions or publishing private transaction details.
- A new consumer needs a complete retained source. A trusted host supplies the original principal, trusted image, authenticated calls, private storage and keys. Controller changes can revoke source access but cannot retract data already delivered. Local rollback, key recovery, archival policy and external backup require separate operational safeguards.

## Evidence required

[PrivateExport.tla](proof/PrivateExport.tla) checks two immutable records, one journal, one independent consumer and one simulated crash under arbitrary interleavings. The model covers both acknowledgement outcomes. A controller switch represents the client noticing a changed identity before dispatch. The first design run reached 650 states and seven witnesses. All nine controls violated StoredFirst. In the partial-write trace, a two-record acknowledgement became possible with only the first item committed. The intended implementation must fail before dispatch in that situation.

Exercise malformed rows, wallet and scope changes, concurrency, crash before acknowledgement, a lost reply after source acceptance, duplicate receipts, restart and consumer replacement. Test the maximum page with real generated Wire bytes and the local canister. Safety does not imply progress when a source or journal is unavailable.
