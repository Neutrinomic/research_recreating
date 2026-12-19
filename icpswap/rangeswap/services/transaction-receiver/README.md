# Private transaction receiver

Use this Node.js client to archive completed RangeSwap transactions for one pool. It is for the pool controller. Wallets should use their own operation receipts. The public catalog and Reactor fill feed receive none of these records.

The [pool contract](../../verification/transactions/CONTRACT.md) defines the records. The [receiver design](DESIGN.md) gives the failure model. All installed checks use disposable local PocketIC instances.

## Connect a trusted client

Import `transactionReceiver` from [receiver.mjs](receiver.mjs). The host supplies a verified generated Wire module, an authenticated replicated update transport, a trusted deployment identity, a private POSIX directory and a dedicated random 32-byte archive key. Use a fresh private file for each network, original pool creation, ordered ledger pair and controller. Reopen it with the same key on restart. Keep the key separately from the journal.

```js
import {transactionReceiver} from './receiver.mjs';

const receiver = transactionReceiver({
  identity: {network, wasm, controller, pool, creation, ledgers: [ledger0, ledger1]},
  actor: {network, wasm, principal: controller, canisterId: pool, wire, update},
  path, key, create: firstRun,
});
try {
  const progress = await receiver.sync(100);
  if (progress.outcome === 'prepare') await receiver.prepare(100);
} finally {
  receiver.close();
}
```

- `network` and `wasm` are lower-case 64-digit hex identities. The local scenario uses a SHA-256 digest of the PocketIC subnet public key and the runner's verified installed module digest. The session checks the actor against the trusted configuration before and after each call. The host must authenticate the endpoint, ledger pair, image, signer and replies independently. Passing labels alone cannot attest a network. An approved compatible image change needs a new session. The journal binds the original stream and controller, so a software upgrade alone need not reset its cursor.
- Pass principal objects or canonical bytes. `creation` is a BigInt. A registered pool has a positive creation. Zero is reserved for configured local fixtures. Raw amounts, owner request numbers and ledger blocks stay BigInts. A paid block numbered zero is valid.
- `update(method, bytes)` sends exactly one replicated request to the configured pool as the selected controller and returns the raw response bytes. The client can request only `read_transactions`, `prepare_transaction_index` and `delete_synced_data`. It has no path to initiate settlement, change permissions or publish records. Controller signing material remains with the host.
- `path` must be a canonical absolute file path in a private directory owned by the process user. A new journal requires `create: true`, which fails if the file exists. Create a new journal from retained history if replacing a controller. Losing source authorization prevents future calls and cannot erase a previous controller's copy.
- `timeoutMs` defaults to 30,000 and accepts 1 through 300,000. A timeout does not cancel an in-flight call.

## Interpret progress

Schedule one call at a time. Both functions take limits from 1 to 100. `sync()` always uses retained history. Another consumer can have acknowledged everything without this receiver storing a single row.

| Outcome | Action |
| --- | --- |
| `confirmed` | Continue from the confirmed sequence. A page may have more records behind it. |
| `caught_up` | The visible archive is fully copied and no legacy slots remain unscanned. Poll later. An outstanding ledger operation may still settle. |
| `prepare` | Call `prepare()` to advance up to 100 historical slots. Resume syncing. |
| `paused` | Wait for dispatch to resume. A read may have saved records locally. No acknowledgement or indexing was issued from the paused observation. |
| `unconfirmed` | The pool declined the acknowledgement. Review the current source state. The saved page remains available for an exact retry. |

The result includes `source`, a snapshot **before** the acknowledgement. It can already be stale. Use `status()` for local `saved` and `confirmed` counts. A difference means a local page still needs source confirmation. Resume with `sync()` after a timeout, lost reply or ordinary restart. It checks every saved item against retained history before retrying. Reducing the limit only affects a fresh page. The first page carries up to 100 records. Later reads reserve one slot to compare the last confirmed row, leaving up to 99 new records. A mismatched stream, changed boundary, failed authentication or malformed payment stops processing. Investigate before retrying. Never manually advance the cursor.

For a local read use `page(after, limit)` in settlement order or `lookup(transaction)` by one-based physical transaction ID. An absent local row returns `null` from `lookup`. Owner request numbers can repeat across ordinary payments and renewals. Historical rows can lack market and LP observations. A missing observation should stay unknown.

## Durability and privacy

Each page commits atomically in SQLite before the client reads it back and sends its exact acknowledgement. A second transaction advances the confirmed cursor only on a successful reply. The receiver uses FULL synchronous mode and requires a local filesystem that honors SQLite locks and durable writes. Concurrent writers must repeat the read after a cursor conflict. Avoid polling loops during outages.

The journal encrypts each canonical single-item Wire receipt and checkpoint with AES-256-GCM. It binds the stream to both, and the settlement sequence and transaction ID to each receipt. SQLite still exposes those two indices, record counts and ciphertext lengths. Decryption verifies each accessed row. The open check verifies counts, the confirmed boundary and any unconfirmed records. Neither protects against restoring an older complete file. Protect process memory, storage, key backups, journal backups and access to decrypted results. The client does not manage keys, provide rollback protection, certify historical replay or replace an independent backup. Source acknowledgement clears only a pending flag. Loss of the journal can be recovered by re-reading from sequence one while the original pool retains history.

## Local verification

Use Node.js 24, RSX CLI 0.1.5, the pinned TLC JAR in `TLC_JAR`, and the local PocketIC executable in `POCKET_IC_BIN` with `POCKET_IC_LIBRARY_PATH` when needed. The [verification plan](proof/verification.toml) expects the pinned local builds and [shared fixtures](proof/dependencies.sha256). Inspect scripts and manifests first. The following commands assume cached packages and never invoke npm lifecycle scripts. The receiver and native tests work with `--omit=dev`. Installed tests require the development dependencies.

```sh
npm ci --offline --include=dev --ignore-scripts --no-audit --no-fund
npm --prefix ../../test ci --offline --ignore-scripts --no-audit --no-fund
cdk-rsx proof doctor
cdk-rsx proof check --offline
```

The [local evidence](evidence.json) summarizes the archived run in `target/checked`. To inspect that run with the pinned inputs, use `node proof/summarize.mjs`. Its cycle samples measure the pool balance difference around each replicated request. The first 100-row acknowledgement reached the pool before its reply was dropped. The second acknowledgement repeats that batch. The caught-up poll reads one saved row for comparison. Back off between idle polls. Each still costs cycles.

| Local sample | Fresh pool cycles | Upgraded pool cycles |
| --- | ---: | ---: |
| Read 100 settled records | 38,335,256 | 18,149,758 |
| First acknowledgement of 100 records | 99,509,644 | 64,554,930 |
| Repeat the same acknowledgement | 78,666,488 | 44,027,446 |
| Caught-up poll | 10,116,998 | 8,769,224 |

These are individual measurements on the mixed local fixture. The fresh response was 21,804 bytes. Its historical counterpart was 14,413 bytes and contained fewer observations. Historical indexing, retries and polling are additional costs. The table cannot predict sustained capacity or costs on another network.

The finite model has two immutable transactions, a crash and an independent consumer. Its 650 reachable states and seven witnesses are complemented by nine deliberate faults. The 14 native checks include a child process exiting at acknowledgement dispatch, rollback on a duplicate transaction, actor drift, cursor races and restart after a lost reply. The installed scenarios exercise 107 completed operations with local ledgers, a 100-row acknowledgement, reply loss, controller replacement and an unchanged financial snapshot. The upgrade scenario also checks the historical scan across two bounded calls. These checks cover sampled executions. They leave universal model correspondence, remote authentication, production scale, backup restoration and host security unverified.
