# Certified receipt recovery

[client.mjs](client.mjs) finds a possible transfer for one owner's RangeSwap request and leg. It takes an IC query agent, an independently trusted root key and the intended ledger and pool principals. Only the owner signs updates to the pool. The client never sends a token transfer or approves an allowance.

For a paired or trusted foreign staging return, or a full-withdrawal renewal, use the [owner receipt finder](finder/README.md). It checks the original request type and ledger before showing a block for approval. The client below handles ordinary request legs.

For a registry treasury payment or a receiver payment to governance, use the [revenue client](revenue/README.md). Each service checks its own command and ledger block.

## Run locally

Use Node 24, CDK RSX 0.1.5, PocketIC 16.1.0 and a freshly built pool. Start in the RangeSwap application directory. Prepare the two pinned official Wasms and checksums using the [release instructions](../../test/official/README.md). With npm packages already cached, these commands install without lifecycle scripts and run the test offline. Set `POCKET_IC_BIN` to the local executable. Adjust the manifest path for the current build.

```sh
npm ci --prefix test --ignore-scripts --offline
npm ci --prefix services/receipts --ignore-scripts --offline
node --test services/receipts/value.test.mjs
cdk-rsx test --artifact target/expanded4/rangeswap.manifest.json \
  --scenario services/receipts/scenario.mjs --output target/receipts.json
```

[The scenario](scenario.mjs) first runs the entire [official ledger journey](../../test/official/scenario.mjs). Both ledgers execute published DFINITY code. PocketIC supplies the local subnet public key, transports IC calls and advances simulated time. The SDK still verifies signatures, certificate time, canister path and witness against the simulator's root. The test exercises the same generated RSX codecs used by the owner client.

- The March ledger has 14 blocks, including two archived batches of five. The client checks every link back to genesis and locates a staged sweep, allowance funding, withdrawal to a subaccount, refund and local tail transfer. It also checks the February ledger's initial three blocks.
- Before a fresh deposit on the February ledger the owner saves the certified tip at index 2. Two approvals precede the pull of 100 tokens plus a 3-token fee. The ledger commits at index 5. Its first archive creation holds up the reply while 65 seconds pass on the local clock. The pool's bounded call expires with the funding unresolved and no credit.
- Five more approvals move the successful pull into the second archive batch. The client checks the eight new blocks from the certified tip at index 10 back to the saved tip. A simulated disconnect occurs after the candidate has been saved. A second invocation verifies a fresh certificate, loads index 5 and submits it with the owner's request 8 and funding leg 0.
- The pool confirms the transfer and applies the credit once. Replay leaves the pool's physical balance at 101, the owner's at 12,868 and the log length at 11. The owner has 100 available in this token. An unrelated 198-token withdrawal on the other ledger remains reserved.
- Twenty-two rejection cases cover missing or mismatched proofs, a saved checkpoint from another ledger or request, the wrong owner, a signed reader, a scan over budget, missing or changed pages, archive routing and a wrong checkpoint hash. Each leaves the original checkpoint unchanged and sends no pool update. Additional cases check replay of a lower signed tip and a certificate too far in the future.

[Value tests](value.test.mjs) include all six [published ICRC-3 vectors](https://github.com/dfinity/ICRC-1/blob/main/standards/ICRC-3/HASHINGVALUES.md). They also check map order, unsupported keys, duplicates, nesting and lossless 64-bit checkpoint numbers.

## Integrating the client

Use separate anonymous and authenticated IC agents for the same trusted network. Supply the root key through trusted network configuration. Never use a key returned by an untrusted ledger or archive. The owner agent needs `getPrincipal`, `rootKey` and the SDK's `update` method. Pass the matching generated RSX wire module as `wire`. Protect the checkpoint directory and use a distinct file per network, ledger, pool, owner, request and leg.

```js
import {icrc3Reader, startBeforeSubmit, sync, reconcile} from './client.mjs';

const watch = {
  reader: icrc3Reader(anonymousAgent),
  rootKey, ledger, pool, owner, file,
  id: 8n, leg: 0,
};

// Optional for a new request only. Run before submitting the original intent.
await startBeforeSubmit(watch);

// Later, if the original result is uncertain, check history without signing.
const {tip, candidates} = await sync(watch);

// On the owner's instruction, verify and reconcile the same request.
const {index, applied} = await reconcile(watch, ownerAgent, wire);
```

Leg 0 funds the request, leg 1 pays the output and leg 2 refunds the remainder. For a request already sent without a checkpoint, skip `startBeforeSubmit`. The first sync then checks back to genesis. Starting at today's tip after an uncertain transfer could exclude its receipt.

The [reader](certified.mjs) follows [ICRC-3](https://github.com/dfinity/ICRC-1/blob/main/standards/ICRC-3/README.md) using the IC SDK. It verifies the certified tip and time, walks backward over complete, disjoint page ranges, checks every block hash and parent link, and rejects rollback. Query replies can suggest an archive only for a subrange of the requested page. The client uses anonymous reads and a fixed method. It rejects nested callbacks.

Local matching uses the memo prefix, owner request number, leg and transfer parties. The pool independently checks its original transfer including the full memo, timestamp, spender, accounts, amount and fee. The client calls `reconcile_at` only after a unique successful `verify_receipt` update. It passes only the request ID, leg and block index. A null index means no candidate was confirmed. A false `applied` can mean a previously settled operation. Check the owner’s operation status before concluding whether funds moved. An absent receipt cannot release a reservation or authorize another transfer.

## Operating limits

- This Node client uses a trusted private directory on a filesystem with exclusive creation, atomic rename and file and directory sync. It writes the verified checkpoint and candidate indices together. A concurrent writer receives an error. After an interrupted write, check the writer is gone before removing an abandoned `.pending` file. Protect against deletion, tampering and rollback of local state separately.
- A scan defaults to 100 blocks per page and 100,000 new blocks per invocation. Use `pageSize` up to 1,000 and choose `maxBlocks` for the expected history. Missing or truncated pages abort the scan. Use a smaller page for a ledger with a lower response limit. The client allows 32 candidate indices per leg, 32 nesting levels and a single archive hop with one range per callback. It rejects duplicate map keys and the SDK-reserved `_isPrincipal` field.
- These local tests use a single PocketIC subnet, local agent transports and two particular releases. They do not exercise public HTTP gateways, delegated mainnet certificates, wallet key custody, archive availability or production throughput. The pool still trusts its configured ledger and archive callbacks when re-reading an index. A certified receipt demonstrates inclusion. It cannot prove a timed-out transfer never happened.
