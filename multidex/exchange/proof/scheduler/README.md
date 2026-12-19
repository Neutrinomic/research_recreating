# Payment concurrency and protected exits

[ExchangeScheduler.tla](ExchangeScheduler.tla) checks a proposed local scheduling policy for the ICRC custody exchange. It uses the SDK's ICRules and ICCall modules. No network, tokens, installed state or Rust code are part of this check.

## What a player can expect in the model

Three users each chose key 7. Their distinct prepared withdrawals lock principal plus fee in raw units. Alice has 10,000 + 1,000 ckUSDC atoms locked, Bob has 100 + 10 ckBTC atoms, and Carol has 500 + 5,000 ckSOL atoms. Each uses a different local fixture ledger. Two transfers may proceed concurrently. When a third cannot start, its prepared reservation survives. The user can check status without initiating another payment.

Only an explicit unknown result permits Alice to request one more attempt. That attempt must use the identical dated instruction before both the intent deadline and the ledger's deduplication deadline. A live call, a consumed second attempt or an expired retry window cannot authorize another send. After the window, only independently verified payment evidence can settle an unresolved debit in this model. A trapped callback can leave an earlier ledger debit and a locked withdrawal waiting for reconciliation.

Two other accounts can trade a fully funded lot locally. A gross 100,000 quote atoms costs the buyer 100,100, pays the maker 99,950 and gives 75 each to the vault and treasury. The base leg is 100,000,000 atoms. An independent cancellation returns 500 held atoms. Neither action needs a ledger transfer. New ordinary work yields to an admitted exit, a delivered response or an enqueued local posting. A peer can continue executing during that time.

## Two different limits

- A physical lane counts an outgoing **payment** with a pending response. At most one lane per instruction may await a callback. A call whose result is unknown can still arrive late at the peer. The ledger must deduplicate identical instructions. The model assumes this peer guarantee and the validity of matched history evidence.
- A logical slot covers an unresolved payment until local confirmation, including the time after a call becomes unknown. A retry reuses that slot. One posted debit releases the lock and its logical reservation. A late reply after confirmation may only consume its callback.

The two counts can differ in either direction. A reply can be lost before the peer acts. Conversely, an earlier transfer can arrive during an explicit retry. History reconciliation can settle it while the retry is still waiting for its callback. The [logical-only control](Logical.cfg) admits a third physical call in that state.

The final nine log records model two reservation thresholds. Ordinary fills stop at six remaining. Recovery work, including a new send and an admitted order cancellation, needs more than three. Only posting can spend the final three positions. One local posting per unresolved slot must still fit. A cancellation is admitted only if its recovery record is available. The model guarantees priority after admission. It does not promise that a full archive can accept an exit.

## Evidence and bounds

| Claim | Obligations and examples |
|---|---|
| SchedulerSafety | Independent caps, one live send per key, original instruction and retry window, rollback of failed send and callback, delayed result, no ledger traffic for a spot fill, priority and record headroom. The witnesses include two simultaneous payments, two different kinds of backpressure, a late peer execution, a concurrent cancellation and settlement inside the reserved tail. |
| DrainsReady | Under weak fairness of the local Serve action, the finite admitted exit, delivered responses and queued postings eventually drain. If service stops at maximum pressure, a reachable state can stutter forever. The successful combined witness uses all three withdrawals, one cancellation and one spot fill. |

A callback can drain by trapping while its payment remains unresolved. There is no fairness assumption on incoming calls, peer execution, delivery, history availability or player retries. The claim excludes guaranteed eventual payment, latency, throughput, arbitrary sustained arrivals, upgrades, ledger reads, deposits and definitive payment failures. The model counts calls awaiting callbacks. It does not bound late peer deliveries still possible after an unknown result.

## Correspondence with the local project

| Local source | Interpretation |
|---|---|
| [Transfer reducer](../../src/engine.rs) and [transfer state](../../src/state.rs) | The business key includes the owner. The reducer checks dispatch status, attempts, expiry, unresolved transfers and previously consumed blocks. The fixture scales the logical cap from eight to two. Only Alice exercises the second attempt. |
| [Transfer entry points](../../src/lib.rs) and [ledger adapter](../../src/ledger.rs) | The proposal tracks physical payment calls independently from transfer status. A count of statuses 2 and 3 alone cannot establish this property. The fixed request record abstracts the exact ledger bytes. The local ledger profile must justify the full allowed retry interval. |
| [History](../../src/history.rs) and [venue](../../src/venue/mod.rs) | The model scales 65,536 total records, 1,024 recovery records and 128 confirmation records down to a nine-record suffix with six and three protected records. It omits record byte limits and storage failures. |
| [Runtime](../../src/runtime.rs) and [Takt posting](../../src/workflows/settlement/operations.rs) | The local continuation and subsequent posting are distinct commits. The model uses a set of ready keys and a reserved local slot. It does not verify Takt capacity, scheduling order, or the absence of a redundant terminal continuation in Rust. Strict priority for already admitted work is a proposed rule. An IC caller cannot choose host message order. |
| [Spot settlement](../../src/spot.rs) | The model checks one fixed accounting outcome and counts any external payment during it as an error. It does not derive actual order matching or inspect emitted calls from Wasm. |

Run from the exchange directory with the SDK-pinned TLA+ tools 1.7.4 JAR.

```sh
export TLC_JAR="$(realpath ../multidex/target/tools/tla2tools.jar)"
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only
```

The [plan](../verification.toml) requires witnesses and a matching counterexample for each deliberate error. Inspect the claim-specific logs and loaded modules in the resulting run directory.
