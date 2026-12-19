# Owner withdrawals when admissions are scarce

Use `capacityExit` for one selected ledger, including when its peer is unavailable. It sends the existing pool withdrawal (route 5) to the signing owner's default account. It never borrows, approves an allowance, deposits, creates transfer authority or reads the other ledger. The two cached fee fields still travel together in the signed request.

## Wallet integration

Import from `client.mjs` in this directory. Use the original creation, registry, pool and ledger principals saved with this balance, including after retirement. Create one instance per signed account and network. Bind `call(method,...args)` to the authenticated owner and pool using the matching generated Wire module. `ledger(id)` returns a synchronous actor handle for that verified ICRC ledger. `now()` returns network time in nanoseconds as a bigint. Pass `connected()` to detect a changed signing principal and call `invalidate()` before switching account, network or pool.

```js
const exit = capacityExit({
  owner, pool, registry, creation, input, wire, call, ledger, now, connected
})
const plan = await exit.review({id, gross, expires})
// Present this exact plan for one explicit user decision.
if (await wallet.confirm(plan)) {
  const result = await exit.confirm(plan)
  showResult(result)
}
```

All token amounts are integer atoms. Use the next owner request ID from `pool_terms` and an absolute expiry within one hour. Retain the signed terms and ID in the wallet before dispatch. Show gross, selected ledger, receiver, fee, net, available, reserved and whether this consumes a protected attempt. With the new Wire table, `kind === 'capacity'` and the plan includes `extended`, `terminal`, `attempts`, `lastAttempt` and `pending`. Without `wire.admission_capacity` (or `call.wire.admission_capacity`), `kind === 'legacy'` delegates to the existing single-asset client. At an old pool's cutoff that client refuses withdrawals while any selected-asset hold remains. Supply the actual Wire table to enable the new path. Failed reads and ambiguous updates never trigger a fallback.

- `refreshAssetFee` offers only a fee refresh for the selected ledger after `retryAt`. It has no quoted net. Check its result, reread and get fresh consent.
- `withdraw` requests admission once. A successful response means accepted. Check `await exit.lookup(id)` for settlement. Verify the owner, pool, route, ledger, destination, amount and fee against the saved plan before attributing a receipt. A different operation can occupy the same proposed ID.
- On a lost response, inspect the original ID. An absent record alone cannot prove refusal while ingress is still pending. Reconcile an unknown leg against authenticated ledger evidence using the original operation and block. Never infer payment from a disappearing hold or retry automatically.
- A stale review, offline selected ledger, changed fee, policy, selected hold, capacity mode, attempt count, request ID or expired deadline requires another review. The pool rechecks at admission. Route 5 does not carry an expected capacity mode, so a full withdrawal can become protected between the final read and admission. A partial request cannot cross that boundary. Inspect remaining attempts after admission.

## Bounds

The 32,768-row prefix can continue if the owner's request IDs and Rechain headroom permit. One million ordinary rows is a ceiling. Four million records must also cover ongoing work and protected exits. These numbers give no throughput guarantee. Use caller-scoped `admission_capacity` and `pool_terms.remaining` together. The client always uses the next ID on this path.

| State | Amount and guard |
| --- | --- |
| Ordinary, including extended | Any gross above the selected fee up to available credit |
| Protected, 2–8 attempts | All selected available credit above the fee. Reserved amounts remain untouched |
| Final attempt | Same full amount, no selected-asset reservation, no pending funding on either ledger and no owned position |
| Exhausted | Stop. Do not retry |

Each owner has eight protected attempts per asset. An unrelated hold on the peer does not consume the selected asset's final right. Once a protected withdrawal is admitted it uses an attempt even if the transfer is definitively refused and credit returns. Repeated refusals can exhaust all attempts with money still available. Fee-sized dust stays available. A final attempt has no guarantee of delivery.

## Local verification

The pinned Node 24, RSX CLI 0.1.5, TLC jar, PocketIC binary and local ledger Wasm must be available. The project fixture uses the ledger at `../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm`. Review the scripts and generated bindings before running. Run in this directory with fresh output paths on each repetition.

```sh
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
npm ci --offline --ignore-scripts --no-audit --no-fund
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir target/plan
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir target/client-plan
node --test client.test.mjs

for candidate in candidate9 candidate10
do
  manifest="../../target/$candidate/rangeswap.manifest.json"
  cdk-rsx verify "$manifest"
  cdk-rsx test --artifact "$manifest" --scenario scenario.mjs --output "target/recheck-$candidate.json"
done

python3 fixture.py reduced
(cd target/reduced && CARGO_TARGET_DIR="$PWD/../cargo" cdk-rsx build --offline --locked --out-dir "$PWD/../reduced-build")
manifest=target/reduced-build/rangeswap.manifest.json
cdk-rsx verify "$manifest"
cdk-rsx test --artifact "$manifest" --scenario scenario.mjs --output target/recheck-protected.json
cdk-rsx test --artifact "$manifest" --scenario debts.mjs --output target/recheck-debts.json
```

`fixture.py` makes a new local copy with only the prefix and ordinary row ceilings changed to 4 and 5. All eight real attempts remain. No account is preloaded. `scenario.mjs` runs on legacy, current and reduced builds. It stops the peer ledger, deposits owner funds, leaves committed withdrawals unresolved, refreshes the selected fee, withdraws available credit and reconciles exact old blocks. Only the reduced build exercises the continuation and protected boundary, including seven refused requests and the last-attempt guard. `debts.mjs` independently tests pending funding and a live position on the reduced build.

See `evidence.json` for installed hashes and model coverage. The TLA+ model bounds credit, holds and attempts. The checks cover finite scenarios, with universal model-to-implementation correspondence unresolved. No live network, full-size exhaustion or throughput measurement is implied.
