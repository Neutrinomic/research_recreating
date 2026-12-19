# Returning staged tokens (J5 and pair exits)

A trader accidentally stages 100 atoms of a trusted foreign token at the pool. At a fee of 2 the pool can return 98 to that trader's default account. Both pool tokens, the foreign ledger's default pool account and other traders' staging balances remain untouched.

## Caller contract

All amounts are integer atoms. The pool exposes IC Wire methods and uses Candid for calls to the selected ledger. Only a controller can enable a vetted ICRC-1 peer with `trust_foreign(ledger, true)`. Passing `false` revokes it. The pair uses a separate exit path described below.

1. Call `mistransfer_balance(ledger)` as an update. The service derives the staging subaccount from the authenticated caller. It returns the gross balance and current fee. The balance read and the return both follow the pool exit policy. A trusted foreign token staged before or after retirement can be returned from the original pool ID. Eligible owners can do this in trading and withdrawal-only modes without a deposit role. A deny rule, mode 2, the RSX dispatch pause, exhausted quota or missing trust prevents a new send.
2. If gross exceeds fee, sign `withdraw_mistransfer(ledger, id, gross, fee, expires)`. IDs are positive and strictly increasing per caller and foreign ledger. The absolute expiry in nanoseconds must be in the future and at most one hour away. The service checks the complete balance and fee again. A new top-up after the read stays staged. It checks trust and pool policy generations again in the turn that records and sends the transfer.
3. Read `mistransfer_status(ledger)` from the same principal, including after a lost response. The service retains the latest admitted request on this key. When dispatch is enabled an exact duplicate returns its saved status even after expiry or a policy change. A refused transfer leaves the funds staged. Use a fresh balance read and ID for a new attempt.
4. For an outstanding transfer call `reconcile_mistransfer_at(ledger, id, block)`. The index is a hint. The pool reads the block from the pinned ledger or follows one exact ICRC-3 archive delegation. It verifies the original transfer, including the caller-derived source, destination, amount, fee, timestamp and memo. No client chooses the archive. For the fixture, `reconcile_mistransfer(ledger, id)` first asks for a candidate index using the saved memo. Use `verify_mistransfer_receipt(ledger, id, block)` to check a paid receipt again without changing its state. Revoking trust invalidates evidence reads already in progress. Missing or ambiguous evidence keeps the request open. Neither a timeout nor a failed lookup authorizes redispatch.

## Pair tokens after admission closes

Use `staged_return_balance(ledger)`, `return_staged(ledger, id, gross, fee, expires)`, `staged_return_status(ledger)` and `reconcile_staged_return_at(ledger, id, block)` with the same arguments and outcomes for either configured pair ledger. The caller must pass the pool exit policy. A new return is available in withdrawal-only mode, after retirement, when ordinary operation slots are exhausted, or when the caller has no book account and all account slots are full. Pending inbound funding prevents a new return. The pool checks eligibility before the read and again before dispatch. The source is always the caller's staging subaccount at the original pool. Empty principals, the pool itself and anonymous users cannot initiate returns. Only that caller's default account can receive the net amount.

Mode 2 stops new balance reads and withdrawals. Evidence can still resolve an earlier send. The separate RSX dispatch pause rejects every recovery update including controller trust changes and evidence lookups. Status queries remain readable. Results of transfers sent before the pause may still be recorded.

| Code | Meaning |
|---|---|
| 0 | Status or balance returned. Inspect the state before inferring delivery |
| 1 | Invalid ledger, owner, amount, ID or deadline |
| 2 | Pool policy or the dispatch pause denies the operation |
| 3 | Untrusted ledger |
| 4 | Per-principal quota or live quota slots exhausted |
| 5 | Balance, fee, expiry, generation or request changed during the reads |
| 6 | Conflicting or superseded ID |
| 7 | A prior transfer remains unresolved or storage is full |
| 8 | Balance or fee read failed or exceeded its supported representation |

| State | Meaning |
|---|---|
| 0 | No admitted operation returned |
| 1 | Sent. A result may still arrive |
| 2 | Outcome unknown. Use evidence lookup |
| 3 | Paid. The optional block includes index zero |
| 4 | Conclusive ledger refusal |
| 5 | Conflicting block evidence. Preserve the request for investigation |

Balance probes, withdrawals and evidence lookups share a budget of ten calls per caller per fixed 60-second window. There are separate budgets for foreign tokens and the two pair tokens combined, each with 128 live quota slots. Exact replays and status queries do not contact the ledger. The pool holds 16 trusted ledger slots, 128 lifetime foreign caller/ledger keys and 65,536 on-demand keys per pair ledger. New keys fail closed when a table fills. Existing keys retain the latest operation and previous paid index, then accept higher IDs after conclusive resolution.

The storage limits are provisioning choices. They do not prove capacity under load or eventual access by a new depositor. An unresolved send may wait indefinitely. The design assumes an honest pinned ledger and its delegated archive. It does not keep every historical receipt. This prototype changes the recovery memory layout and requires a fresh installation or an independently checked migration from the earlier layout.

## Reproduce the checks

Use the [pool prerequisites](../../README.md), a built [fixture ledger](../../peers/ledger/README.md), Node 24 with the locked test dependencies, CDK RSX 0.1.5, the pinned TLC JAR and local PocketIC. From `rangeswap/`, inspect the [plan](proof/verification.toml) and [staging helper](stage.py) first. The helper copies inputs into an isolated directory and prints its path. It leaves the service-wide proof manifest intact.

```sh
work="$(python3 -I -B verification/recovery/stage.py)"
cd "$work"
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir target/design
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir target/checked
```

[Foreign](proof/Foreign.tla) explored 729 states with two requests, one staged account, a revocation and reauthorization, fee movement and lost replies. The two controls accepted stale authorization and overwrote an outstanding request. [Quota](proof/Quota.tla) explored 383 states for one caller at 0, 59 and 60 seconds. Its control split the quota by method. [StagedExit](proof/StagedExit.tla) explored 96 states for two pair ledgers, a second depositor, withdrawal-only mode, retirement, full admission, dispatch pauses and local or archived evidence. Its controls used the default vault, sent during a pause and accepted an unverified hint. [TrustedExit](proof/TrustedExit.tla) explored 246 states for new foreign returns, including retired and paused pools, revoked trust, a deny rule, a depleted quota and policy changes during the read. Its controls reject eligible owners under the old deposit policy, bypass ledger trust and ignore generation changes. Together the checks reached 21 requested witnesses. These finite searches do not establish eventual recovery.

[Native tests](../../src/recovery/tests.rs) exercise identity, stale decisions, exact rollover, block zero, late callbacks, reused blocks and pair isolation under a full foreign table. [Book tests](../../src/book/staged_exit.rs) cover full account and ordinary slot admission, pending funding, blocked users and mode changes. The [installed scenario](../../test/recovery.mjs) checks actual wallet, staging and vault balances, trust changes, policy, a lost reply, authenticated recovery, conflicting receipts, refusal, replay, and late returns of both pair tokens and a trusted foreign token after retirement on the original pool. The previous policy prevented ordinary callers from returning foreign tokens in withdrawal-only mode. Existing outstanding sends retain their identities and still require exact evidence before another request can be sent. The installed tests cover specific histories. Full correspondence to the model remains unresolved.

## Optional DFINITY archive check

With the March 9 pinned ledger, manifest and interface already present in `target/official`, run the staging helper with `--official`. It copies the local assets and tested scenario helpers without downloading anything. Run the same proof checks, then run this additional test from the staging directory.

```sh
RANGESWAP_RECOVERY_OFFICIAL=1 cdk-rsx test --artifact target/checked/build/rangeswap.manifest.json \
  --scenario test/recovery.mjs --output target/official.json
```

The optional test reads a paid receipt from the pinned DFINITY ledger and then from its checked archive. The fixture separately exercises missed replies and state changes. The DFINITY run does not inject a lost reply.
