# Find the funds after a fee conversion

Use [inspectConversion](inspect.mjs) when a controller needs to explain a [V5 fee conversion](../README.md), especially a price refusal. A past deposit and the amount still available in the pool answer different questions. **Never add those numbers together.**

| Observed state | What the operator can say | Safe next check |
| --- | --- | --- |
| `unfunded` | This command failed price protection before its funding call. A planned amount can already be present. | Read the current input balance and obtain a fresh protected quote if needed. |
| `deposited` | The deposit settled. Price protection stopped the swap. | Compare the historic deposit with present staging and pool balances. Look for later claims before considering recovery. |
| `pending` | The original conversion remains open. | Check the current stage and command ID. Manual commands require controller action. |
| `unknown` | Funding or a pool request went out and confirmation is missing. Even a changed balance cannot identify the outcome. | Follow the original pool request or ledger block. Keep the command open. |
| `paid` | A completed conversion records an output withdrawal net of the output fee. | Check `payoutBlock` on the output ledger. Block zero is valid. |
| `unavailable` | The requested receipt could not be established. | Check the receiver, both ledgers, route, controller, dispatch state and retained history. Refresh the view after activity settles. |

## Local client

Bind `fees.call` to a trusted local V5 Wire client with the authenticated receiver controller. Supply the original registration and command terms independently. The [PocketIC scenario](scenario.mjs) uses this form.

```js
import {inspectConversion} from './inspect.mjs';

const view = await inspectConversion({
  fees: {canisterId: self, call: (name, ...args) => ctx.call(ctx.baseline, name, ...args)},
  receiver: self,
  pool,
  token: inputLedger,
  outputToken: outputLedger,
  route: 0,
  side: 0,
  id: 3n,
});
console.log(view.state, view.guidance);
```

`wallet`, `staged`, `credit` and `fee` are observed **input** atoms. `deposited` is historical input. `paid` is historical **output**. Values are big integers. For a ledger approval, the wallet block can identify an approval. A previously confirmed allowance can lack an approval block. Payment and origin labels never authorize a transfer.

The helper performs up to eight queries and one controller-only `balances` update. The update samples peers. It incurs costs and can fail. The helper issues no payment, proof, retry or configuration command. It accepts a result only when `info` confirms the receiver and controller, dispatch is open, both token sides match, and the same status, route, retained boundary and command surround the sample. It uses the exact ID even if the bounded log returns a later command. Unsupported command kinds and terminal decisions outside code 0 or 3 return `unavailable`.

The nine calls do not produce an atomic snapshot. A balance can change independently. A change that reverses between observations may be invisible. Matching reads cannot authenticate an untrusted adapter, prove a debit independently of the service, prevent a later change or guarantee progress. Use the original service receipts and verified ledger history for settlement.

## Local checks

The [design check](../target/operator-check-deP2PlNf/design/report.json) covered 198 states with 14 witnesses and 12 deliberate faults in [SafeFeeView](proof/FeeView.tla). It models representative manual and automatic ICRC-1 conversions. The [combined plan](../target/operator-check-deP2PlNf/checked/report.json) also checked 43 [client tests](inspect.test.mjs), three PocketIC installations and pinned inputs. Unit tests cover the reverse direction, approval funding, history eviction, block zero, changed replies and loss of any one of the nine responses.

The [12 installed observations](evidence.json) reuse the unchanged [price-age scenarios](../lag/README.md) with the C14 pool, V5 registry and V5 receiver. The comparison checks the original balance and ledger outcomes and the receiver state before and after each inspection.

- [Fresh conversion](../target/operator-check-deP2PlNf/checked/fresh.log) showed 94 available input atoms before the receiver recorded the deposit. The helper reported `unknown` until the original request was confirmed. Later the receiver recorded a net 89 output.
- [Early refusal](../target/operator-check-deP2PlNf/checked/expired.log) showed 100 wallet atoms and zero pool credit.
- [Late refusal](../target/operator-check-deP2PlNf/checked/deposited.log) showed a 94-atom deposit, 2 staged atoms and 94 current credit. After the separate claim the same historical receipt showed 94 deposited, 2 staged, 0 current credit and 92 in the wallet.

## Recheck

Inspect the [check plan](proof/verification.toml) and local scripts. `python3 -IB verify.py` checks saved results and exercises 48 altered observation rows. For a new disposable local repeat, use the same local tool paths and cached packages as the [receiver](../README.md). Run from this directory.

```sh
set -euo pipefail
export CARGO_NET_OFFLINE=true npm_config_offline=true
export RANGESWAP_POOL_DIR="$(realpath ../../../target/candidate14)"
export RANGESWAP_REGISTRY_DIR="$(realpath ../../../target/reg14-strict/final/build)"
sha256sum --strict --quiet --check inputs.sha256
out=$(mktemp -d "$(realpath ../target)/operator-check-XXXXXXXX")
cdk-rsx proof doctor
cdk-rsx proof check --design-only --offline --tlc-jar "$TLC_JAR" --out-dir "$out/design"
cdk-rsx proof check --offline --tlc-jar "$TLC_JAR" --pocket-ic "$POCKET_IC_BIN" --out-dir "$out/checked"
python3 -IB verify.py "$out"
```
