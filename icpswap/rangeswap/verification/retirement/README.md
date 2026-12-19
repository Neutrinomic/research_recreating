# J22 retirement inventory

Use the original pool's canister ID and creation number. A replacement pool for the same pair has its own ledger accounts, request numbers, operations and history. Retirement keeps the original canister available for owner exits, evidence and late staging. These controller methods provide observations only. They never authorize a payment, migration, sweep or registry clearance.

## Read the local books

On the original canister, call `retirement_inventory(creation, 0, 0, 16)`. The first page carries the pool, registry, creation, ledger identities, configured fees, protocol claims, inventory and the current Rechain revision. Verify the identities. Continue with `retirement_inventory(creation, page.revision, page.next, 16)` until the optional next offset is absent. A page contains at most 16 entries total, in three sections.

1. Accounts in allocation order give the owner, derived staging subaccount, per-asset available and reserved amounts, number of pending funding operations, high-water mark and current exit permission. Permission alone does not guarantee enough credit, storage capacity or fee coverage.
2. Operations in admission order identify the owner and request, route and decision, related position and order, and all three leg dispositions. Each leg names the asset index, state, gross, fee and any retained block. State 2 includes unresolved ledger calls, even if Takt has already blocked the workflow. State 6 is historical dust. Never add that historical amount to the current available balance. State 8 is disputed evidence, with the disputed block shown for investigation.
3. Live positions in ascending ID order identify the owner, liquidity, active order, order state and carried fee claims. For a current principal and income preview read `position(id)` and recheck the book revision before combining results. The portfolio has at most 64 live positions. Protocol and LP claims are components of inventory.

A missing page means a wrong creation, an active pool, invalid pagination or a stale revision. Discard a partial scan if the revision changed and start again. The revision is chain 0's next record index. This pins local custody decisions, independently of timers and ledger callbacks yet to be recorded. An end cursor says only that the local enumeration is finished.

## Check a late transfer

On the original canister, call `retirement_staging(creation, owner)` with a known principal. This can inspect a sender who never opened a pool account. The update derives the owner's staging subaccount, reads each pinned ICRC ledger and returns the original pool identity, ledger identities and the time interval of the observations. An absent token observation means a balance or fee read was unavailable. Direct ledger arrivals can occur without a book revision. Separate balance and fee calls are observations at different instants. They give no certified common ledger height.

Only controllers can use these two views. The owner uses the original canister's `operation(id)`, `reconcile_at(id, leg, block)` and normal signed exits. A missing reply on the second token leaves the first receipt intact. A proven refusal restores the gross to available once. An unresolved send keeps the funds reserved. Do not resend a payment based on a missing reply.

Both controller responses always return `can_clear = false`. There is no complete enumeration of direct deposits by principals outside the local books. These methods provide neither a certified vault reconciliation nor evidence of settlement or migration for every possible claim. Unexplained default-account value and dust remain in custody.

## Reproduce the checks

Use the pinned CDK RSX 0.1.5 toolchain, Node 24, the project test dependencies installed with scripts disabled, a local PocketIC binary and the pinned TLC JAR. Build the [ledger fixture](../../peers/ledger/README.md) first. Review [the plan](proof/verification.toml), the [staging helper](stage.py) and the [installed test](../../test/retirement.mjs) before executing. From the project root, with `TLC_JAR` and `POCKET_IC_BIN` set, run

```sh
work=$(python3 -I -B verification/retirement/stage.py)
cd "$work"
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir target/design
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir target/full
```

The finite model has one owner, two token payments, one replacement pool, a late transfer and a two-page reader. Its five witnesses include interruption, delivery, refusal, changed revision and late staging. Three controls deliberately accept a mixed revision, clear on an empty local book, or inspect a replacement pool. The native test checks the 16-entry limit, stale revisions and invalid cursors. The installed scenario uses a simulated registry caller, two actual pool installations and two local ledgers. It exercises a live LP, one lost withdrawal reply, independent reconciliation, an LP exit with one refused leg, restoration and a late transfer by an owner with no local row. This is finite implementation evidence. Registry governance, availability, certified ledger snapshots and universal correspondence remain separate obligations.
