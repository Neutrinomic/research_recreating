# LP principal, earnings and claim costs

The [income reader](reader.mjs) answers three questions for one owner in one registered pool. How much principal does each position represent at the observed price? What did it earn? How much would reach the wallet if the owner claimed each position separately at the cached fees?

The reader never signs or sends an update. Use it after [finding the pool](../README.md), including a hidden or retired generation. Use the existing [position client](../../liquidity-client/README.md#price-changes-and-position-commands) for an action and [activity history](../../owner-activity/README.md) to check settlement.

## What the local wallet showed

A registered C14 pool held 33 positions for one owner. Two trades earned fees for positions 1 and 33. The other 31 positions stayed outside the traded price range. All figures below are atoms in canonical ledger order. The two token balances have different units.

| Before transfer | Token 0 | Token 1 |
| --- | ---: | ---: |
| Principal across 33 positions | 126,125 | 29,243 |
| Income on position 1 | 46 | 41 |
| Income on position 33 | 2 | 2 |
| Total unclaimed income | 48 | 43 |
| Estimated ledger fees on separate claims | 3 | 2 |
| Estimated wallet delivery | 43 | 39 |
| Estimated new pool credit | 2 | 2 |

A claim leaves principal and liquidity in place. The two atoms on each leg of position 33 stay spendable in the pool. The first amount is below the fee and the second equals the fee. Combining income across positions before subtracting fees would overstate wallet delivery.

The two local installations followed different settlement paths.

- In the [direct pool scenario](scenario.mjs) a transfer between pages invalidated the old view. A fresh read split the portfolio between 32 positions for the sender and one for the recipient. The first payout reached the recipient while a ledger fee change held the other 41 atoms. Unclaimed income was already zero. After restoring the original fee the owner resumed delivery. The two ledgers recorded blocks 2 and 9. Repeating the request and making another claim produced no second payment. The original owner claimed position 33 after retirement. See the [local result](target/audit-0XJ2zdcb/checked/income.log).
- In the [wallet scenario](handoff.mjs) two tabs prepared request 38. The transfer won. The other tab rejected the stale claim before dispatch. The recipient used a 32-byte subaccount. Token 1 delivered 39 there. Token 0 held 46 after a fee change from three to four. After reconnecting, the owner explicitly returned that leg to available pool credit. The paid leg was ineligible for return. Repeating the return was refused. See the [wallet result](target/audit-0XJ2zdcb/checked/handoff.log). The shared map simulates two tabs and reopening the client within one process.

## Connect a local wallet

Supply the pinned registry principal as bytes, the V5 and C14 generated Wire tables, and an account-bound query transport with its own deadlines. The [local transport](scenario.mjs) calls PocketIC. Create one reader per view.

```js
import {createIncomeReader} from './reader.mjs';

const reader = createIncomeReader({registry,registryWire,poolWire,query});
const view = await reader.scan(owner.toUint8Array(), originalCreation, {
  onProgress({examined,total}) { showProgress(examined,total); }
});
showPositions(view.rows);
showIncome(view.ledgers,view.principal,view.income,view.estimate);
showPoolBalances(view.balances);
```

- Take `originalCreation` from the selected registry row. Use a positive BigInt. The reader checks the registered C14 module hash before sending queries to that pool. Registry metadata alone cannot authenticate a running module or an untrusted adapter.
- Each `estimate` leg gives gross income after the protocol share, the estimated charged fee, the wallet net and the new available credit. `balances.available` and `balances.reserved` are observed balances across **all** this owner's operations at this pool. Never add those balances to the estimates as if a claim had executed. Check the original operation for each paid, held or unknown leg.
- Honor `canExit` and `paused` when displaying actions. Before asking for consent, fetch a new position plan with the same creation, owner and position ID. Recheck the pool, ledgers, live fees, order, approval, destination, minimum amounts, expiry and next request. The overview omits approval and order details. A transfer carries accrued income to the recipient. Existing pool credit stays with the sender.
- Cancel with `reader.cancel()` and clear any previous view on account or deployment changes. Starting another scan cancels the last one. An outstanding query may finish later. Progress contains counts only.

| Error code | Next step |
| --- | --- |
| `changed` | Reopen the original creation and refresh from the first page. |
| `identity` | Reconnect the intended owner and check the registry identity. |
| `generation` or `interface` | Check the original creation and reviewed registry and pool builds. |
| `incomplete` | Check the transport and service replies. Retry the full read before acting. |
| `cancelled` | Discard the abandoned scan. |

A failed read cannot establish an empty portfolio. A stable empty result still requires a matching caller. A wrong signer can also cause `changed` when the two ID lists differ.

## Cost and scope

The [recorded comparison](evidence.json) used the same owner, creation, 33 positions and stable service revisions. Both paths agreed on every ID, range, liquidity, principal and income.

| Read path | Queries | Request bytes | Reply bytes |
| --- | ---: | ---: | ---: |
| Existing detailed holdings in pages of eight | 63 | 266 | 4,049 |
| New income overview in pages of 32 | 14 | 127 | 1,533 |

These are generated Wire payloads in local PocketIC. They exclude transport envelopes. The overview reduces round trips and payload for this task. It still recomputes accrued income in both pool queries. The measurements do not establish cycle savings, latency, throughput or upstream ICPSwap performance. For approval and order details, use the existing position read.

The [design](DESIGN.md) checks owner IDs, batch rows, per-asset totals, caller and revisions. It recomputes full principal in Q96 arithmetic. The two earnings queries share pool accounting code. Neither is an independent proof of all fee calculations. The [verifier](verify.py) separately recomputes this fixture's earnings from fixed boundary prices, liquidity and fee growth. The account and registry observations close separately. A new trade or transfer can make a completed read stale immediately. Under continuous changes a scan can fail repeatedly.

## Local verification

The [design report](target/audit-0XJ2zdcb/design/report.json) records 576 distinct states, 10 witnesses and 14 expected counterexamples across [page consistency](proof/Pages.tla) and [ICRC payout arithmetic](proof/Claims.tla). The [combined proof plan](target/audit-0XJ2zdcb/checked/report.json) ran 21 checks, including dependency hashes, 43 [reader](reader.test.mjs) and [boundary](bounds.test.mjs) tests, 39 earlier client tests and two fresh PocketIC scenarios. The 10,000-position reader check uses generated Wire bindings with synthetic replies. The installed scenarios each use 33 positions and local fixture ledgers. Universal implementation correspondence remains unresolved.

The [full workspace check](target/suite-gUeXMchd/test.log) also rechecked the retained evidence for the 22 journeys and 263 public declarations. These J10 and J12 exercises supplement the [historical matrix](../../journeys14/README.md).

Inspect the [check plan](proof/verification.toml), scripts and [inputs](inputs.sha256) before executing. In the prepared local workspace run `python3 -IB verify.py` to check the saved evidence, including 37 altered observations. For a fresh run, use the pinned tool paths and cached packages described in the [workspace guide](../../../README.md). Run from this directory.

```sh
set -euo pipefail
export CARGO_NET_OFFLINE=true npm_config_offline=true
sha256sum --strict --quiet --check inputs.sha256
out=$(mktemp -d "$(realpath target)/audit-XXXXXXXX")
echo "$out"
cdk-rsx proof doctor --design-only --tlc-jar "$TLC_JAR" >"$out/doctor-design.log"
cdk-rsx proof check --design-only --offline --tlc-jar "$TLC_JAR" --out-dir "$out/design" >"$out/design.log" 2>&1
cdk-rsx proof doctor --pocket-ic "$POCKET_IC_BIN" --tlc-jar "$TLC_JAR" >"$out/doctor.log"
cdk-rsx proof check --offline --tlc-jar "$TLC_JAR" --pocket-ic "$POCKET_IC_BIN" --out-dir "$out/checked" >"$out/checked.log" 2>&1
python3 -IB verify.py "$out"
```
