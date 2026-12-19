# Guarded owner withdrawal

Use this adapter with the original pool, creation, registry, selected ledger and authenticated wallet. It imports the earlier `../exit-capacity` client for owner history, policy, balance, last-attempt, fee and deadline checks. Pass the matching generated Wire table. A missing table or a guarded endpoint without capacity support fails closed.

```js
import {capacityExit, guardedRequest} from './client.mjs'

const exit = capacityExit({
  owner, pool, registry, creation, input, wire, call, ledger, now, connected
})
const plan = await exit.review({id, gross, expires})
if (exit.guarded && plan.action === 'withdraw') {
  const arg = wire.withdraw_guarded.encodeRequest([guardedRequest(plan)])
  await showIcrc21Consent('withdraw_guarded', arg)
}
if (await wallet.confirm(plan)) {
  const result = await exit.confirm(plan)
  showResult(result)
}
```

Use the next owner request ID, a gross amount in atoms and an expiry in Unix nanoseconds within one hour. All three are bigints. Bind `call(method,...args)` to one owner and pool, and `ledger(id)` to the verified ICRC ledger. `now()` returns network time in nanoseconds. `connected()` returns the active principal. Invalidate the instance before switching networks, principals or pools. Persist the plan before dispatch. A fee refresh is a separate confirmation and requires another review. The peer ledger can remain offline.

For new admissions, the update compares the signed selected ledger, ID, policy epoch, available credit, reservations, pending funding count, storage mode and remaining protected attempts. It then reserves through the existing route 5 checks in the same actor turn. The direction, gross, both transfer fees and expiry are explicit. The only possible recipient is the caller's default account. ICRC-21 renders these signed preconditions. A preview is advisory.

| Mode | Admission rule |
| --- | --- |
| 0 | Prefix ordinary, no protected attempt |
| 1 | Extended ordinary, no protected attempt |
| 2 | Full selected available balance above fee, consumes one protected attempt |

There are eight protected attempts per asset. The final one requires no selected-asset hold, pending funding or open position. Earlier holds remain separate from available credit. A refused transfer can still consume an attempt. Eventual delivery is not assured.

- If another user fills the last ordinary slot before admission, the guarded method rejects the stale request. A `stale_exit_terms` reply requires a fresh review. No automatic retries or downgrades occur.
- On a lost response inspect `await exit.lookup(id)`. Verify the exact operation, ledger, amount, fee and destination against the saved plan. A missing receipt is inconclusive while ingress is pending. Reconcile uncertain transfers against ledger evidence.
- A recorded owner request compares its original economic terms even after expiry or fee changes. Admission guards are preconditions only. Historical rows do not store them. Replaying a known payout cannot spend another attempt.
- An older Wire table with only `submit_detailed` uses that method and sets `exit.guarded` to false. With that interface, capacity can still change after consent and a full withdrawal can become protected. Applications requiring the stronger contract should require `exit.guarded` before signing.

## Local checks

Use Node 24, RSX CLI 0.1.5, a local TLC jar, PocketIC and the checked pool and ledger fixtures. Review the scripts and generated bindings first. The earlier wallet and test imports need their pinned dependencies installed. Set `TLC_JAR`, `POCKET_IC_BIN` and `POCKET_IC_LIBRARY_PATH` to local paths. Run in this directory and choose fresh report paths.

```sh
npm ci --offline --ignore-scripts --no-audit --no-fund
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir target/design
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir target/check
node --test client.test.mjs
cdk-rsx test --artifact "$OLD_MANIFEST" --scenario compatibility.mjs --output target/older.json
cdk-rsx test --artifact "$NEW_MANIFEST" --scenario compatibility.mjs --output target/current.json
cdk-rsx test --artifact "$NEW_MANIFEST" --scenario guarded.mjs --output target/full.json
cdk-rsx test --artifact "$REDUCED_MANIFEST" --scenario guarded.mjs --output target/reduced.json
```

The reduced local fixture uses a prefix of four and ordinary ceiling of five. Keep eight protected attempts. It creates both storage transitions through signed calls, between the wallet's final read and dispatch. The full build exercises a real intervening reconciliation. Both check default settlement, ICRC-21, malformed consent, conflicts and exact replay after expiry and a fee change. The finite model and local tests do not establish universal correspondence or production capacity. The accompanying evidence covers the staged candidate 10 derivative only.
