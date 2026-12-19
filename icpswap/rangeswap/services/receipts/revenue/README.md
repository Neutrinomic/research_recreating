# Find and verify the two protocol payments

Registry governance and the fee receiver controller can each recover a payment whose ledger reply was lost. The [operator client](recovery.mjs) finds a candidate block and requests approval to verify that single transfer. **It cannot originate or repeat a payment.** Each service checks its own evidence. The two commands can share an ID.

| Payment | Signer | Command | Source record |
| --- | --- | --- | --- |
| Realized creation revenue from registry V5 to the fee receiver | Registry governance | `reconcile_surplus(id, {some:block})` | Private `treasury_status` |
| ICS from the V4 fee receiver to governance | Current receiver controller | `confirm_transfer(id, block)` | Active outgoing command, then its entry in `logs` |

Use the [fee receiver guide](../../fees/README.md) for claims, conversion, approval recovery and verification of pool operations. These have separate settlement rules. The receipt client here handles the two outgoing transfers above. No service upgrade or new permission is required.

## Local result

A creator paid 88 atoms into the registry. Activating a [C14 pool](../../../target/candidate14/rangeswap.manifest.json) earned the registry 60. Another 12 backed a refundable passcode and 16 remained available. Governance could not spend 61. The [local installations](evidence.json) exercised two independent ledger timeouts, each after a real debit.

| Step | Gross debit | Ledger fee | Recipient credit | Verified block |
| --- | ---: | ---: | ---: | ---: |
| Registry spend 1 to receiver | 60 | 3 | 57 | 5 |
| Receiver command 1 to governance | 57 | 3 | 54 | 15 |

The registry still had exactly 28 in its vault after both payments. Returning the remaining passcode restored the creator's 12 once. The receiver finished at zero. Governance held 54 in its default account. The ledger’s final supply was 12,942, equal to the initial 13,002 less the fees on 20 approvals and transfers. **The governance transfer did not burn those 54 atoms.**

Both runs installed the [cached DFINITY ledger modules](../../../test/official/README.md) in disposable PocketIC. The local February module acted as manager ledger and the configured ICS asset. [Market setup](market.mjs) sets local time before installing the receiver's minute timer. The ledger uses small archives of 1,700 bytes so both payments trigger archive creation. The [scenario](payments.mjs) advances the simulated clock by 65 seconds after each debit, before letting the registry or receiver process a reply. Explicit approvals and revocations move the target blocks into archives. These settings are for test reproducibility. No public deployment or throughput claim follows from them.

## Using the recovery client

Use Node 24, the exact generated Wire of each service and authenticated registry and receiver query adapters. The [working integration](registered.mjs) uses local signers. Supply trusted service and principal identities independently of the ledger. Treat gross and fee as the original signed amounts. Do not substitute the current ledger fee.

```js
import {revenueRecovery} from './recovery.mjs';
import {icrc3Reader} from '../certified.mjs';

const common = {ledger, rootKey, connected, query, reader: icrc3Reader(anonymousAgent)};
const treasury = revenueRecovery({
  ...common, kind: 'treasury', id: 1n, gross: 60n, fee: 3n,
  service: registry, wire: registryWire, authority: governance,
  recipient: receiver, file: treasuryCheckpoint,
});
const payment = revenueRecovery({
  ...common, kind: 'receiver', id: 1n, gross: 57n, fee: 3n,
  service: receiver, wire: receiverWire, authority: controller,
  recipient: governance, pool, route: 0, side: 1, file: receiverCheckpoint,
});
```

Use principals for identities and BigInts for amounts, command IDs and block numbers. Set `side` to the configured token side of the original pool. Use an absolute checkpoint path in a private directory for each service, operator and command. `query(service, authority)` returns an authenticated read function taking the method and positional arguments. `connected()` returns the active signer. Invalidate the previous session when switching operators.

1. For a new operation, call `await client.start()` before submitting the original payment through the service. This optional step records a verified ledger tip only if the service record remains absent. To investigate an already pending payment, skip enrollment. Without a checkpoint the client verifies to genesis.
2. Call `await client.review()`. Display the service, signer, ledger, source command and timestamp, recipient, gross, fee, net and proposed block. A registry review includes the physical balance observed at admission. A receiver review includes the route, pool, token side, initiating actor, nonce and start time.
3. Only `action === 'reconcile'` offers an update. Show the method and exact bytes from `Uint8Array.from(plan.arg)`. Pass the original frozen plan to `await client.confirm(plan, signer, showAndApprove)`. The signer provides `getPrincipal()`, `rootKey` and `update(canisterId, {methodName, arg})`. Only a literal `true` authorizes one evidence command. Declining consumes the prompt. After approval, the client verifies a fresh ledger tip, the original terms and the operator session again.
4. Check `accepted` and `status`. Delivery requires a matching service receipt at the approved block, even after a lost response. A positive reply with an unresolved command leaves the payment pending. If a read fails or the block differs, inspect the original service. Never issue another debit based on elapsed time. Wait for registry confirmation before initiating a receiver payout. That ordering is an operator procedure.
5. Call `client.invalidate()` when the session ends. Reopen with the same scope and protected checkpoint. Treat a missing entry or an evicted log as unresolved. Keep prior records for investigation. The V4 receiver retains 512 completed commands.

The [reader](rows.mjs) and [selector](select.mjs) check typed service records and exact transfer fields. The ledger's certified prefix and saved indices are committed together. Scans default to 100 blocks per page and 100,000 new blocks per call. Missing history, a mismatched scope, a changed identity or an incomplete archive stops review. Zero or several candidates cannot be confirmed. Handle stale `.pending` locks only after checking for an interrupted writer. Protect the local directory and backups from deletion and rollback.

## Read cost and coverage

With five blocks per page, the two initial searches used the following anonymous requests. A resumed search at the same tip issued one new tip request per payment and fetched no pages. The counts exclude private service queries, updates and independent on-chain checks.

| Two payments combined | Tip requests | Ledger pages | Archive pages |
| --- | ---: | ---: | ---: |
| [From genesis](target/batch-l_86zvqc/checks/genesis.log) | 2 | 8 | 8 |
| [With pre-payment checkpoints](target/batch-l_86zvqc/checks/checkpoint.log) | 2 | 4 | 3 |
| Reconnect at the same tips | 2 | 0 | 0 |

## Verify offline

The [design](DESIGN.md) and [RSX plan](target/batch-l_86zvqc/checks/report.json) cover 553 states, 29 witnesses and 40 deliberate faults using the [IC callback model](proof/Revenue.tla). The [arithmetic checks](proof/Revenue.smt2) include 23 obligations, 9 examples and 10 deliberate errors. The 48 combined checks include both installed scenarios and 22 [Node tests](target/batch-l_86zvqc/checks/native.log). The [client controls](controls.mjs) also exercised changed approval bytes, missing archive pages, competing operators, revoked authority and mismatched post-payment blocks. No tests were skipped. These results leave universal implementation correspondence unresolved.

Use Node 24, Python 3.11+, Java, cdk-rsx 0.1.5, Z3 4.15.4, TLC 1.7.4 and PocketIC 16.1.0 in the prepared local workspace. Review [the runner](run.py), [its dependencies](dependencies.sha256) and [evidence verifier](verify.py). Run from `rangeswap/services/receipts/revenue`.

```sh
sha256sum --strict -c --quiet SHA256SUMS
python3 -IB models.py
python3 -IB test_models.py
python3 -IB verify.py target/batch-l_86zvqc | cmp - evidence.json
python3 -IB test_verify.py target/batch-l_86zvqc
```

For fresh runs set `TLC_JAR`, `POCKET_IC_BIN` and the required local library path. Run `python3 -IB run.py` and use the new batch directory in both verification commands. The negative suites reject 15 altered design samples and 37 changes to the execution evidence. The test assumes a trusted local root, authenticated service reads and a protected operator host. It cannot establish eventual settlement, live deployment safety or secure controller custody.
