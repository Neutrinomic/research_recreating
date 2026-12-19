# Wallet review for staged returns and receipt recovery

The [recovery wallet](../../test/wallet/recovery.mjs) works with the original pool ID, even after the registry replaces a retired pair. Each instance needs an authenticated owner, a fixed canister ID and the generated IC Wire adapter signed by that owner. The `now` function returns nanoseconds as a BigInt. On a network, pool or account change call `invalidate()` before switching the adapter and construct a fresh wallet.

```js
import {recoveryWallet} from './test/wallet/recovery.mjs';

const w = recoveryWallet({owner, pool: originalPool, call, now});
const prior = await w.returnStatus(ledger);
const plan = await w.reviewReturn(ledger, prior.id + 1n, expires);
```

Show the owner, original pool, creation, retirement status, ledger, staging subaccount, destination, request ID, expiry, gross amount, current fee and net amount. The only possible destination is the owner's default account. Call `await w.confirmReturn(plan)` only after explicit approval of that exact object. Each review allows one confirmation. Changed terms, a different pool or owner, an expired deadline and a newer review invalidate the old approval. A lost response consumes it too.

- Both pair tokens use `return_staged`. The pool checks eligibility for withdrawal-only mode, retirement or admission saturation. An unresolved funding transfer may prevent return.
- Other tokens use `withdraw_mistransfer`. The pool's trusted-ledger list and exit policy still apply. The service derives the staging account from the caller.
- Review consumes one balance probe. Confirmation uses a fresh probe and then the signed return. A successful round trip therefore uses three of ten calls in that 60-second window. Pair ledgers share one window and foreign ledgers share another. Indexed evidence lookups can consume an additional call. Reading local status requires no ledger probe.
- Inspect both the result code and the fresh status. For a lost response query `w.returnStatus(ledger)` on the original pool. A pending, missing or disputed result cannot establish that a transfer failed. Avoid resubmission. Only a paid status supplies a confirmed block and net amount. A definitive refusal leaves the balance staged and requires a fresh review with a higher ID.

## Evidence review

Use one of these alternatives, display the returned method, ledger, request, leg or staging account, destination, amounts and block hint, then ask for explicit approval.

| Purpose | Read without dispatch | Prepare one approval |
|---|---|---|
| Pair or trusted foreign return | `w.returnStatus(ledger)` | `w.reviewReturnEvidence(ledger, id, block)` |
| Ordinary operation or LP leg | `w.legStatus(id, index)` | `w.reviewLegEvidence(id, index, block)` |

For ordinary operations the indices are 0 for funding, 1 for output and 2 for refund. LP payouts use 1 and 2 for token 0 and token 1. Missing operations or legs return `null`. A blocked ordinary leg must be in the unknown state. A staged return may be sent or unknown. A paid ordinary or foreign receipt can be verified again with its recorded block. The current service has no separate paid-receipt verification endpoint for a pair return.

Block zero is valid. Omit the hint only for a foreign return or ordinary leg on a ledger supporting the pool's memo lookup. A pair return always needs an index. The index is only a hint to the original pool. The wallet cannot choose an archive or supply receipt bytes.

After approval call `await w.confirmEvidence(plan)`. This sends one evidence request and queries the resulting status. A true `accepted` flag can precede a worker recording payment. Check the queried state again if necessary. A false result does not authorize another transfer. Neither the evidence paths nor status reads invoke a transfer method.

## Local checks and limits

The [model](proof/RecoveryReview.tla) explored 150 states. Seven witnesses cover both return types, block zero, a wrong hint, a memo lookup, a pool switch and invalidation during a confirmation. Four controls deliberately allowed a pool switch, stale approval, replay or trust in an incorrect hint. The model assumes a pinned transport and honest pool and ledger. It abstracts the actual ICRC block parser, fee arithmetic and asynchronous scheduling. The [service checks](../recovery/README.md) cover transfer and policy behavior separately.

The [wallet tests](../../test/wallet/recovery.test.mjs) include concurrent confirmations, lost responses and changed identities, consent, policies and evidence. The [installed scenario](../../test/wallet/recovery.scenario.mjs) activates an empty pool through a simulated registry principal. It checks an incorrect top-up block, a correct funding block, an uncertain withdrawal to a subaccount, a stale review at retirement, and late returns of both pair tokens and a foreign token. The optional official path checks two DFINITY receipts before and after archive delegation. One is a foreign return from a retired pool and one is an ordinary staged deposit at a second activated pool. The fixture injects missed replies. These are local histories. They do not prove all implementations equivalent, certify query responses or guarantee eventual settlement.

Run from the application root with the pinned SDK, TLC, PocketIC, installed test dependencies, fixture ledger and verified build artifact. Set `RANGESWAP_RECOVERY_OFFICIAL=1` for the extra archive checks with the March 9 pinned ledger assets already available under `target/official`. Use fresh report paths.

```sh
(cd verification/wallet_recovery && cdk-rsx proof doctor --design-only && cdk-rsx proof check --design-only --out-dir ../../target/wallet-recovery-proof)
node --test test/wallet/recovery.test.mjs
cdk-rsx verify "$POOL_MANIFEST"
cdk-rsx test --artifact "$POOL_MANIFEST" --scenario test/wallet/recovery.scenario.mjs --output target/wallet-recovery-run.json
```
