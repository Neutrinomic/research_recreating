# Creator recovery after repeated ledger refusals

The recovery client is an optional companion to the [creator wallet](../README.md).
Use it when the registry has returned the entire withdrawal balance after
exhausting ordinary attempts. A pending transfer still owns its reservation.
Check its receipt before considering another withdrawal.

On registry V5 the [exit wallet](../exit-recovery/README.md) adds a private SQLite journal, a warning for the last attempt and automatic discovery of archived receipts.

## Wallet integration

Import `exitClient` from `./exit12/client.mjs` in the creator directory. Pass
`owner`, `registry`, `manager`, `connected`, `now`, `journal`, `registryCall`
and `ledger` with the same contracts as the creator wallet. The extra
`registryWire` argument is the approved generated Wire module for the
registry bound to `registryCall`. The client needs the manager's read-only
`icrc1_fee` method. Keep trusted IC time, ledger amounts and ordinary IDs as
JavaScript BigInts. Recovery sequences are unsigned 32-bit numbers.

1. Call `inspect()` with the owner signed in. Show the status, hint, available
   gross, fee, remaining ordinary attempts, pending payments, passcodes and
   earliest retry time. If the registry has no matching funded wallet, the
   client reports `missing`.
2. Call `review({action:'withdraw',expires})` with an explicit expiry at most
   five minutes ahead. Allow for signing latency. The client checks the owner,
   manager ledger, latest refusal, full balance, current ledger fee, sequence,
   cooldown, quota and open obligations. The only destination is the owner's
   default account.
3. Display owner, registry, recovery sequence, destination, ledger, gross,
   fee, net, revision, previous refusal timestamp, deadline and quota. For
   ICRC-21 use the plan's `method` and `Uint8Array.from(plan.arg)` on the same
   registry as the signed-in owner. Get fresh approval for these exact terms.
   Pass the original frozen plan to `confirm(plan)` once. Invalidate the
   session on wallet or network changes. Never submit the preview separately.
4. Save the recovery sequence separately from the ordinary request number.
   The journal must be durable across tabs and devices, with atomic
   insert-if-absent, read and compare-and-delete operations. Keys use
   `registry/owner/withdraw-exit/sequence`. A regular request with the same
   number retains its original receipt and journal entry.
5. Call `resume(sequence)` after a disconnect. The `latestExit` value from
   `inspect()` identifies the latest admitted recovery when present. If a
   submission has no known receipt, the journal retains it as `unknown`. Do not send a replacement.
   An absent receipt can require operator investigation. A rejected request
   did not admit a payment. A refused transfer has its own receipt and needs
   a new review after the cooldown. A paid receipt includes the block number,
   which may be zero.
6. For a pending receipt use
   `review({action:'reconcile',sequence,block})` and separately approve
   `confirm(plan)`. This asks the registry to verify existing ledger evidence.
   Omit `block` only for a ledger supporting lookup without a hint. The
   original fee remains in the receipt even after later fee changes. Check
   the actual settlement status as well as `evidenceAccepted`. Another
   session may have settled the receipt concurrently.

## Limits

| Available capacity | Earliest retry |
| --- | --- |
| First recovery after ordinary attempts | 60 seconds from the ordinary withdrawal request |
| Further protected attempts, up to 16 total per owner | 15 minutes from recovery refusal |
| Shared attempts, up to 5,600 across the registry | 24 hours from recovery refusal |

The shared count is advisory and can fall between review and submission.
The registry checks availability on admission. Exhausted capacity, a balance
at or below the fee, and an unresolved ledger outcome can still prevent an
exit. No client timer retries a payment.

## Verification

The verification plan binds the local registry manifests, previously reviewed
ledger fixture, shared test helpers, generated client files and package locks.
Use Node 24, the locked creator, registry test and shared test dependencies,
RSX CLI 0.1.5, `TLC_JAR`, `POCKET_IC_BIN` and, when needed,
`POCKET_IC_LIBRARY_PATH`. Review the scripts before running from this folder.

```sh
cdk-rsx proof doctor
cdk-rsx proof check --offline
```

The finite model covers a single owner and up to two recovery attempts.
Node tests cover each of the 5,616 possible recovery sequence numbers.
The [local evidence](evidence.json) identifies the exact installed image.
The PocketIC scenario shares a single journal between the
[indexed creator client](../growth/README.md) and this helper. It exercises
four ordinary refusals, 16 protected refusals and a shared withdrawal with
lost replies. Both the original private API receipts and the five existing
journal entries survive this handoff. These traces leave universal model
correspondence, deployed peer identity, remote query authentication,
production ledger behavior and journal persistence unverified.
