# J5 across a registered KEEP

A transfer can reach its owner before the local pool receives a reply.
An upgrade must preserve that uncertainty and all the evidence needed to
resolve it. The operator cannot send again or grant a credit. The [J5
contract](../../../../SPEC.md) keeps the owner's staging accounts
separate from inventory and the default vault.

## What this rehearsal admits

Use the registered V5 direct C13 to C14 path. Begin with withdrawal-only
mode, two principals and a separate refused ordinary withdrawal of 100.
Each principal stages funds on both pinned assets and one trusted foreign
asset. Record the exact requests, caller, fee, deadline, ledger and slot
as part of the local setup. The return table keeps the most recent request
per owner and ledger, so this first exercise requires ID 1 only. Unknown
ownership, an unrecorded occupied slot, changed trust or a second request
requires separate evidence. Do not infer the complete population by
enumerating unsettled rows alone.

Require a single trusted ledger with the recorded version. Read the six
owner-scoped status records and the controller's physical pages at offsets
0, 32, 64, 96 and 128, including empty intermediate pages. All pages must
match one pool management version. The staged rows share a physical
sequence starting after the 128 foreign slots. Preserve the same request
and ledger identities across every decision.

- A confirmed payment requires a matching ledger block, including block 0.
- A decoded refusal must have no corresponding debit.
- An unknown return must have a matching open row, no outstanding physical
  callback and exactly one independently observed transfer with the same
  sender, destination, signed terms, timestamp, slot and request ID.
  The observer must leave the row unknown.
- Work still being sent, disputed transfers and unknown results without
  complete evidence block this rehearsal.

Reconcile these transfers and ordinary receipts with one set of used
blocks per ledger. Compare all three independent ledgers and the original
staging balances while stopped. Preserve the pool's two vault balances and
the separately reserved withdrawal. A later dust deposit belongs to its
staging owner. It is outside the earlier transfer.

## After reopening

Require owner-authorized reconciliation with the correct block on each
ledger. Reject a different owner or hint. Repeating the original request
must return the same result. Neither reconciliation nor replay may add a
ledger block. Only the subsequent ordinary withdrawal may move its reserve.
Compare the original and new clients. Record the ledger heights, gross,
fees, nets, staging and wallet balances without publishing private requests.

The bounded model and installed tests assume a quiet local fixture with
reviewed keys, unarchived ICRC-3 history, pinned controllers and no
concurrent external writers. This does not resolve a genuinely missing
transfer or restore erased historical terms.
