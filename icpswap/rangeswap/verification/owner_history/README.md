# Caller operation history

The [query](../../src/owner_history.rs) reads the same retained request index as `list_operations`. Its status projection is shared with `operation`, including the check for an uncertain ledger response. The query adds no persistent data. It accepts an exclusive request number and returns at most 32 entries in ascending order. The raw query accepts zero for an empty page. Use positive page sizes to traverse the index.

The caller can see the requests they submitted and the automatic exits assigned to their account. Signing as the recipient of a transferred position does not expose the sender's history. A selected order by itself does not identify a request as automatic. The operation must carry the worker's execution opcode. The order and position fields describe the time of commit, so a placement remains visible after a later cancellation or exit. A protocol fee collection has no owner request number and does not appear here.

## Wallet use

Pass the signed caller, pool principal and generated client adapter to the [reader](../../test/wallet/history.mjs). Create a fresh reader on account, pool or network changes. Each call below sends one query.

```js
const history = ownerHistory({owner, pool, call});
const first = await history.page(0n, 16);
if (first.next !== null) await history.page(first.next, 16);
const result = await history.lookup(requestId);
```

An exact lookup checks the first row after `requestId - 1n`. Its `state` is `found` with an `entry` only when the ID matches. A larger ID or an empty result gives `missing` with the requested ID and the highest accepted ID. A query failure propagates to the caller. A missing result alone cannot establish that a payment did not run. Check the original request and ledger evidence before considering a replacement.

Display the action label alongside the decision and `settled` flag. Each leg names its ledger, confirmed net, reservation and next action. Use its index with the request ID for reconciliation. The local ledger supports `reconcile`. A ledger with indexed history requires verified evidence and `reconcile_at`. An eligible unsent reservation can be resumed by request ID. Wait for the agreed fee on a fee hold and investigate disputed evidence separately. The reader sends no updates.

## Evidence and bounds

The [TLA+ model](proof/OwnerHistory.tla) checks two owners, a visitor, three request numbers per owner and pages of two entries. It represents direct trades as settled and cancellation and automatic exit as awaiting a payout. It abstracts the actual transfer workflow, prices, amount calculations and encoding. TLC checked 31,169 distinct states. Witnesses cover an automatic exit, a gap used by another owner, continuation and different actions at the same request number. Controls deliberately leak another owner's row, repeat a cursor, substitute a later request for a gap, mislabel an automatic exit and report settlement early. All five violate the invariant. This bounded check does not establish general implementation equivalence or eventual settlement.

The [wallet tests](../../test/wallet/history.test.mjs) cover all user routes, LP labels, identity checks, independent leg actions and missing requests. The [installed scenario](../../test/history.mjs) checks the generated client against ordinary operation status, two owners and an anonymous visitor. It exercises an automatic payout with a malformed reply, reconciliation without a second payment, sparse request numbers, a full page, revocation and manual cancellation.

To reproduce, use the app root, an unused output path, the pinned TLC JAR in `TLC_JAR`, the installed JS dependencies and a verified local pool artifact. The installed scenario also needs `POCKET_IC_BIN` and the local ledger peer Wasm.

```sh
(cd verification/owner_history && cdk-rsx proof doctor --design-only && cdk-rsx proof check --design-only --out-dir ../../target/owner-history-model)
node --test test/wallet/history.test.mjs
cdk-rsx test --artifact "$POOL_MANIFEST" --scenario test/history.mjs --output target/owner-history-run.json
```
