# Cancelling a released limit by order ID

**T-03 remains partial.** The [new method](../../exchange/src/venue/handles.rs) lets a member close one public remainder with `cancel_released(order_id)`. Both original key methods remain usable. The [v9 baseline](../../exchange/artifacts/limits/exchange.manifest.json) supports key cancellation and a bulk watermark. See the [design contract](INTEGRATION.md) for what changes for an existing order and the [local rehearsal](../../results/HANDLES.md) for installed evidence.

## Why the two numbers matter

Alice and Bob each use key 7. Alice's limit initially has no public ID. ID 5 becomes hers only when the first trade commits. Alice already has an unrelated live order with key 5. The [model](OrderHandles.tla) also includes Bob's live order at ID 2, an ordinary order at ID 3 and a killed FOK at ID 4.

| Request at execution | Expected change |
|---|---|
| Alice sends ID 5 before release | Missing. Key 5 is untouched. A subsequent release can still trade. |
| Bob sends ID 5 after release | Missing. Bob can close his own ID 2. A retry through his key 7 leaves Alice's order alone. |
| Alice sends ID 5 after release | Resolve the ticket by owner and permanent ID. Require Alice's matching stage at key 7 with status 18. Record the ordinary key cancellation in Rechain. |
| Alice sends ID 5 after the book was packed | Find the same ticket even though its working slot moved from 5 to 4. The new ticket in slot 5 survives. |
| Alice retries a cancelled or expired ID from the archive | Report the committed outcome without a write. Filled orders retain their fills and refuse cancellation. |

An ID lookup never falls back to key lookup or bulk cancellation. A missing, foreign, zero or ineligible ID cannot trigger a sweep, even if an order is overdue. The model checks these rules at execution. It does not predict message induction order or reserve a cancellation of a future ID.

## Money and commit boundaries

The initial state is the funded checkpoint of the [staged limit model](../stagerest/README.md). Alice holds 202.202 ckUSDC for two ckBTC at 101. Her other order is fixed background liquidity. A qualifying release buys one at 100. In quote atoms the first payment costs 100,100,000 and the live hold becomes 101,101,000. The invariant checks the complete target portfolio against literal amounts, including aggregate counterparty proceeds, fees and refund count. Bob's 101.101 ckUSDC hold is tracked separately.

| Disposition | Alice's free ckUSDC | Held ckUSDC | ckBTC bought | Total buyer fee in ckUSDC |
|---|---:|---:|---:|---:|
| Waiting | 47.798 | 202.202 | 0 | 0 |
| First execution | 48.799 | 101.101 | 1 | 0.100 |
| Cancel or expire the public remainder | 149.900 | 0 | 1 | 0.100 |
| Later sale of half a unit at 101 | 48.82475 | 50.5505 | 1.5 | 0.12525 |
| Cancel after that sale | 99.37475 | 0 | 1.5 | 0.12525 |
| Later sale of the entire remaining unit | 48.8495 | 0 | 2 | 0.1505 |

The 30 schedules consist of 18 fixed paths and 12 races between a later sale and cancellation. The races use both handle types, both serial orders and the clock ranks before, at and after expiry. At equality the expiring order cannot trade. The first valid close releases only the remaining hold. Each subsequent retry consumes zero records. The IC model covers accepted ingress, forgotten responses, trap rollback, local clock progression and a KEEP upgrade. Rechain checks admission refusal, atomic projection, immutable history on refusal and replay at every prefix. The model has no ledger sends.

## Check locally

Use CDK RSX CLI 0.1.5, Python 3 and Java with the pinned TLA+ tools 1.7.4 JAR. From the workspace root run

```bash
out=$(mktemp -d)
TLC_JAR="$PWD/multidex/target/tools/tla2tools.jar" \
  python3 -B verification/orderhandles/check.py "$out/handles" --check --jobs 4
```

The [runner](check.py) invokes `cdk-rsx model check --target ic` in fresh directories. The [reviewed summary](summary.json) binds the model, configuration, runner, SDK modules and JAR. The positive search must finish with 140 distinct states and an empty queue. Each of the 21 witnesses must have a nonempty trace. Each of the 21 deliberate faults must violate `OrderHandlesSafety` after initialization. Controls include confusing a key with an ID, using a physical slot after packing, accepting an unrelated ticket, running maintenance on refusal, sweeping all earlier tickets, refunding a stale amount, renewing a commitment after release and losing state on KEEP.

## Limits

This finite search models selected histories for two owners, one changing staged buyer and fixed opposing trades. Price eligibility is assumed. The clock ranks represent order around deadlines, not exact installed timestamps. The archive is a sequence with unique lookup in place of the indexed implementation. Packing includes one new unrelated ticket. A KEEP uses the SDK's heap-preserving installation rule. No new alias table or asynchronous lookup is assumed.

The model abstracts a successful expiry sweep into one economic transition. It omits simultaneous unrelated maintenance, lease renewal, invalid storage layouts, fee rounding beyond these examples, variable assets, full wallets, AMM and pool orders, work scheduling, response delivery guarantees and equivalence to Rust. The [installed test plan](INTEGRATION.md#evidence-required-on-disposable-pocketic) still applies. These design results alone cannot verify T-03.
