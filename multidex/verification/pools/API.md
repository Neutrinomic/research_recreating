# Set aside and recover ckUSDC in a personal pool

Use a funded local test identity and its own exchange installation. The exchange moves already credited cash between two balances belonging to that identity. It issues no credit and opens no position. A transfer to a pool or back to the wallet uses one synchronous Rechain decision. It requires no ledger transfer, approval, timer or Takt settlement. A subsequent payout to the external test wallet still uses the normal [ICRC flow](../../exchange/README.md).

## Recover a missing result

1. Preserve the installation, principal, market, request key and exact reviewed terms. A lost reply can follow an accepted update. Do not retry under a new key.
2. Ask `pool_receipt(key)` as the original owner. Match a successful result against the request, including ID, name and mode as applicable. Refresh balances separately. A receipt records balances at acceptance. It is never a live account view.
3. For an empty result, keep the request pending. The owner can separately review and confirm permanent closure of this one key. The desk requires a fresh lookup and expires the confirmation after 90 seconds. A refusal to close leaves the original request unresolved.
4. Send `close_unused_pool_key(key)` only with that consent. The IC serializes the two updates. If the original committed first, this call returns its original receipt and does nothing else. If closure committed first, the caller receives op 4. Every later financial request under that key conflicts. A missing closure reply is recoverable by the same owner lookup.
5. A committed transfer to the wrong intended pool cannot be reversed by closing a key. Review a new return from the actual credited pool. A separately authorized cash return remains available when a funding outcome is uncertain. Never silently select a different pool on a cache miss.

The [installed quota check](recovery-quota.mjs) closes 128 keys. An attempted 129th close is refused. Its original request can still commit, so the customer must keep the original marker. Run `bash verification/pools/recovery-quota.sh` to repeat the local check.

The [installed browser journey](../pool-missing.mjs) tests both delivery orders, including browser restart, late delivery and a lost closure reply. [The other browser journey](../pool-browser.mjs) covers a lost funding reply, stale lists and switching identities and markets. The gateway is a local test fixture. It does not establish public identity or authenticated Internet query delivery.

## Wire methods

All keys and pool IDs are positive u64 values. Pass amounts as u128 integers in millionths of ckUSDC. Use exact integer parsing. One ckUSDC is 1,000,000 atoms. Each update takes the caller from the IC message. Controller, exchange and anonymous identities cannot act as customers.

| Method | Effect |
|---|---|
| `pool_account()` query | Return this owner's free wallet balance, order holds, payout locks, total pool cash and pools in creation order. An eligible caller with no seat sees empty balances. |
| `pool_receipt(key)` query | Read the immutable result for this owner or return an empty result. Conflicting transfer, order and other reserved keys report 10. |
| `create_pool(key, name, isolated)` update | Assign a new lifetime ID, record mode and exact label, and start with zero cash. An existing seat is required. |
| `fund_pool(key, pool_id, amount)` update | Move at least 10 ckUSDC or all remaining free cash if smaller. A zero amount is invalid. No order hold, withdrawal lock or other pool is available. |
| `return_pool_cash(key, pool_id, amount)` update | Return any positive amount up to the pool cash balance. A full return is possible even while paused or at the protected journal limit. |
| `close_unused_pool_key(key)` update | Return the prior pool receipt or permanently retire an unused key. Available during a pause, subject to ordinary journal space and the closure limit. |

Names permit up to 64 Unicode scalars and 256 UTF-8 bytes. C0 and C1 control characters, DEL and leading `=`, `+`, `-` and `@` are disallowed. The API accepts an empty name. The desk supplies “Pool” for a blank entry. Duplicate display names are allowed. The mode records the owner's choice for future activity. Neither mode currently permits financed entry.

### Results

* `PoolAccount` contains `code`, `revision`, `free`, `held`, `locked`, `cash` and `pools`. Each row contains `pool_id`, `name`, `isolated`, `cash` and its last change revision. The account revision is the venue revision.
* Every other method returns `PoolReceipt` with `code`, `op`, `key`, `pool_id`, `name`, `isolated`, `amount`, `wallet_after`, `cash_after`, `revision` and `when_ns`. The two balances refer to free wallet cash and this pool immediately after acceptance.
* Read the code first. Code 0 and op 0 indicate a missing receipt on lookup. Operations 1, 2 and 3 denote creation, funding and return. Operation 4 contains only the key, revision and time in addition to the code and operation. Every other field is blank, false or zero. It carries no authority to move cash.
* Codes 1, 3, 5, 6, 7, 8 and 10 indicate a forbidden caller, pause, invalid terms, insufficient free cash, capacity, missing seat or unavailable pool, and conflicting key respectively. Unexpected errors, ambiguous replies and mismatched terms must leave an unresolved instruction pending.

### Bounds and persistence

A seat may own 64 permanent pools and record 128 unused pool key closures. Pool IDs are global and never reused. The journal holds 65,536 records. Reserve one additional final return for every funded pool before checking existing operations. A partial return needs ordinary space. A full return consumes its own reservation. The separate 1,024-record reserve protects legacy recovery. This guarantee concerns an internal return. It does not promise unlimited ledger payouts or continued service after exhaustion.

The [venue v9 owner](../../exchange/src/venue/memory/v9.rs) stores the display metadata, balances, receipts, ordinals and counters. [The reducer](../../exchange/src/venue/pool.rs) checks the commitment to the exact name and mode on creation and replay. Recovery requires the retained private registry as well as the original Rechain actions. [KEEP](../keep-pools.mjs) covers a changed image and a subsequent same-image upgrade. The [bounded funding check](../poolfunding/README.md), [closure check](../poolclosure/README.md) and [integer checks](../poolbounds/README.md) are separate from implementation tests.
